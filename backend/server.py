from fastapi import FastAPI, APIRouter, HTTPException
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
import os
import logging
from pathlib import Path
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any
import uuid
from datetime import datetime
import base64
import numpy as np

# Try importing cv2; if unavailable, raise descriptive error on use
try:
    import cv2  # type: ignore
except Exception:  # pragma: no cover - handled at runtime
    cv2 = None  # fallback; we'll validate in endpoint

# DBSCAN for clustering
try:
    from sklearn.cluster import DBSCAN  # type: ignore
except Exception:  # pragma: no cover
    DBSCAN = None

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# MongoDB connection
mongo_url = os.environ['MONGO_URL']
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ['DB_NAME']]

# Create the main app without a prefix
app = FastAPI()

# Create a router with the /api prefix
api_router = APIRouter(prefix="/api")


# Define Models
class StatusCheck(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    client_name: str
    timestamp: datetime = Field(default_factory=datetime.utcnow)

class StatusCheckCreate(BaseModel):
    client_name: str


class Polygon(BaseModel):
    points: List[List[int]]  # [[x,y], ...]

class Group(BaseModel):
    id: int
    color: str
    layer: int
    polygon: Polygon
    box: List[int]  # [x,y,w,h]
    members: List[int]  # indices of member polygons
    meta: Optional[Dict[str, Any]] = None

class SegmentRequest(BaseModel):
    image_base64: str
    min_area: Optional[int] = 1200  # filter tiny blobs
    sensitivity: Optional[str] = "normal"  # tiny|normal|aggressive

class SegmentResponse(BaseModel):
    width: int
    height: int
    polygons: List[Polygon]
    boxes: List[List[int]]  # [x, y, w, h]
    groups: Optional[List[Group]] = None  # advanced grouping output

class CloudSaveRequest(BaseModel):
    image_base64: str
    polygons: List[Polygon]
    meta: Optional[Dict] = None

class CloudDoc(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    image_base64: str
    polygons: List[Polygon]
    meta: Optional[Dict] = None
    created_at: datetime = Field(default_factory=datetime.utcnow)

# Character Library Models
class CharacterPart(BaseModel):
    type: str  # circle|ellipse|rect|path
    props: Dict[str, Any]

class CharacterConfig(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    name: str
    kind: str  # personality
    default_size: int = 24
    color: str = "#FFFFFF"
    parts: List[CharacterPart] = []
    created_at: datetime = Field(default_factory=datetime.utcnow)


# Utility functions

def _strip_base64_prefix(data: str) -> str:
    if "," in data and data.strip().startswith("data:"):
        return data.split(",", 1)[1]
    return data


def _decode_base64_image_to_bgr(image_base64: str):
    raw = _strip_base64_prefix(image_base64)
    try:
        img_bytes = base64.b64decode(raw)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid base64 image: {e}")
    np_arr = np.frombuffer(img_bytes, np.uint8)
    img = None
    if cv2 is None:
        raise HTTPException(status_code=500, detail="OpenCV not available on server. Please install opencv-python-headless.")
    try:
        img = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to decode image: {e}")
    if img is None:
        raise HTTPException(status_code=400, detail="Failed to decode image: None result")
    return img


# ------------------ SEGMENTATION & GROUPING ------------------

def _segment_clouds(img_bgr, min_area: int = 1200, sensitivity: str = "normal"):
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    _, thresh = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    kernel = np.ones((3, 3), np.uint8)
    opened = cv2.morphologyEx(thresh, cv2.MORPH_OPEN, kernel, iterations=1)

    contours, _ = cv2.findContours(opened, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    h, w = opened.shape[:2]
    polygons = []
    boxes = []

    centers = []
    areas = []
    aspects = []
    perimeters = []

    if sensitivity == "tiny":
        min_area = max(30, int(min_area * 0.2))
    elif sensitivity == "aggressive":
        min_area = max(40, int(min_area * 0.5))

    for cnt in contours:
        area = cv2.contourArea(cnt)
        if area < max(30, min_area):
            continue
        peri = cv2.arcLength(cnt, True)
        epsilon = 0.008 * peri  # slightly tighter approximation for better edges
        approx = cv2.approxPolyDP(cnt, epsilon, True)
        pts = [[int(p[0][0]), int(p[0][1])] for p in approx]
        x, y, bw, bh = cv2.boundingRect(cnt)
        polygons.append({"points": pts})
        boxes.append([int(x), int(y), int(bw), int(bh)])
        cx, cy = x + bw / 2.0, y + bh / 2.0
        centers.append((cx, cy))
        areas.append(max(1.0, float(area)))
        aspects.append(bw / max(1.0, float(bh)))
        perimeters.append(max(1.0, float(peri)))

    boxes_sorted_idx = list(range(len(boxes)))
    boxes_sorted_idx.sort(key=lambda i: boxes[i][2] * boxes[i][3], reverse=True)
    boxes = [boxes[i] for i in boxes_sorted_idx]
    polygons = [polygons[i] for i in boxes_sorted_idx]
    centers = [centers[i] for i in boxes_sorted_idx]
    areas = [areas[i] for i in boxes_sorted_idx]
    aspects = [aspects[i] for i in boxes_sorted_idx]
    perimeters = [perimeters[i] for i in boxes_sorted_idx]

    groups = _group_clouds_dbscan_with_meta(w, h, centers, areas, aspects, perimeters, polygons, boxes, sensitivity)

    return {
        "width": int(w),
        "height": int(h),
        "polygons": polygons,
        "boxes": boxes,
        "groups": groups,
    }


# ------------------ SHAPE ANALYSIS ------------------

def _pca_orientation(points: np.ndarray) -> float:
    pts = points.astype(np.float32)
    mean = np.mean(pts, axis=0)
    centered = pts - mean
    cov = np.cov(centered.T)
    eigvals, eigvecs = np.linalg.eigh(cov)
    idx = np.argmax(eigvals)
    v = eigvecs[:, idx]
    angle = np.degrees(np.arctan2(v[1], v[0]))  # -180..180
    if angle < -90:
        angle += 180
    if angle > 90:
        angle -= 180
    return float(angle)


def _shape_metrics(hull_pts: List[List[int]], members_idx: List[int], boxes: List[List[int]], areas: List[float], perimeters: List[float]):
    hull = np.array(hull_pts, dtype=np.int32)
    hull_area = cv2.contourArea(hull)
    member_area_sum = float(np.sum([areas[i] for i in members_idx]))
    solidity = (member_area_sum / max(1e-6, hull_area)) if hull_area > 0 else 0.0
    gx = int(np.min([p[0] for p in hull_pts])); gy = int(np.min([p[1] for p in hull_pts]))
    gw = int(np.max([p[0] for p in hull_pts]) - gx); gh = int(np.max([p[1] for p in hull_pts]) - gy)
    peri_sum = float(np.sum([perimeters[i] for i in members_idx]))
    compactness = (peri_sum ** 2) / (4.0 * np.pi * max(1.0, member_area_sum))
    pts_arr = np.array(hull_pts, dtype=np.float32)
    angle = _pca_orientation(pts_arr)
    centered = pts_arr - np.mean(pts_arr, axis=0)
    cov = np.cov(centered.T)
    eigvals, _ = np.linalg.eigh(cov)
    if eigvals[0] <= 1e-6:
        eccentricity = 1.0
    else:
        eccentricity = float(np.sqrt(max(eigvals)) / np.sqrt(max(1e-6, min(eigvals))))
    return {
        "solidity": float(solidity),
        "extent": float(member_area_sum / max(1.0, float(gw * gh))) if gw * gh > 0 else 0.0,
        "compactness": float(compactness),
        "angle": float(angle),
        "eccentricity": float(eccentricity),
        "bbox": [gx, gy, gw, gh],
    }


# ------------------ REAL OBJECT TEMPLATE MATCHING ------------------

def _template_library() -> Dict[str, np.ndarray]:
    def rect(rx=0.2, ry=0.2, rw=0.6, rh=0.6):
        x, y, w, h = rx, ry, rw, rh
        return np.array([[x,y],[x+w,y],[x+w,y+h],[x,y+h]], dtype=np.float32)
    def circle(cx=0.5, cy=0.5, r=0.45, n=36):
        t = np.linspace(0, 2*np.pi, n, endpoint=False)
        return np.stack([cx + r*np.cos(t), cy + r*np.sin(t)], axis=1).astype(np.float32)
    def triangle():
        return np.array([[0.5,0.1],[0.2,0.8],[0.8,0.8]], dtype=np.float32)
    def u_shape():
        return np.array([[0.2,0.2],[0.2,0.8],[0.8,0.8],[0.8,0.2],[0.6,0.2],[0.6,0.6],[0.4,0.6],[0.4,0.2]], dtype=np.float32)
    def t_shape():
        return np.array([[0.2,0.2],[0.8,0.2],[0.8,0.35],[0.6,0.35],[0.6,0.8],[0.4,0.8],[0.4,0.35],[0.2,0.35]], dtype=np.float32)
    def l_shape():
        return np.array([[0.2,0.2],[0.5,0.2],[0.5,0.6],[0.8,0.6],[0.8,0.8],[0.2,0.8]], dtype=np.float32)
    def hexagon():
        t = np.linspace(0, 2*np.pi, 6, endpoint=False)
        return np.stack([0.5 + 0.45*np.cos(t), 0.5 + 0.45*np.sin(t)], axis=1).astype(np.float32)
    def arrow():
        return np.array([[0.2,0.45],[0.65,0.45],[0.65,0.3],[0.8,0.5],[0.65,0.7],[0.65,0.55],[0.2,0.55]], dtype=np.float32)
    def crescent(n=24):
        outer = circle(0.55,0.5,0.35,n)
        inner = circle(0.45,0.5,0.25,n)[::-1]
        return np.vstack([outer, inner])
    def cross():
        return np.array([[0.4,0.2],[0.6,0.2],[0.6,0.4],[0.8,0.4],[0.8,0.6],[0.6,0.6],[0.6,0.8],[0.4,0.8],[0.4,0.6],[0.2,0.6],[0.2,0.4],[0.4,0.4]], dtype=np.float32)

    templates = {
        "pot": u_shape(), "pan": rect(0.25,0.45,0.5,0.25), "bottle": rect(0.45,0.2,0.1,0.6),
        "cup": rect(0.35,0.45,0.3,0.25), "kettle": rect(0.35,0.35,0.3,0.35),
        "spoon": rect(0.47,0.2,0.06,0.6), "fork": rect(0.46,0.2,0.08,0.6), "knife": rect(0.46,0.2,0.08,0.6),
        "ladle": rect(0.45,0.15,0.1,0.7), "spatula": rect(0.43,0.2,0.14,0.6), "tongs": rect(0.42,0.2,0.16,0.6),
        "hammer": t_shape(), "wrench": l_shape(), "scissors": rect(0.4,0.25,0.2,0.5),
        "umbrella": triangle(), "hat": triangle(), "boot": l_shape(),
        "fish": circle(0.45,0.5,0.25,20), "bird": triangle(), "plane": arrow(), "car": rect(0.25,0.45,0.5,0.22),
        "house": np.array([[0.2,0.5],[0.5,0.2],[0.8,0.5],[0.8,0.85],[0.2,0.85]], dtype=np.float32),
        "tree": triangle(), "heart": np.array([[0.5,0.25],[0.65,0.38],[0.75,0.5],[0.5,0.85],[0.25,0.5],[0.35,0.38]], dtype=np.float32),
        "star": hexagon(), "ring": circle(0.5,0.5,0.45,36), "crescent": crescent(28), "arrow": arrow(), "cross": cross(),
        "circle": circle(), "rect": rect(),
    }
    return templates


def _contour_from_points(pts: np.ndarray) -> np.ndarray:
    pts = pts.reshape(-1,1,2).astype(np.float32)
    return pts


def _match_real_object(hull_pts: List[List[int]], angle_deg: float, bbox: List[int], group_mask: Optional[np.ndarray] = None) -> Dict[str, Any]:
    templates = _template_library()
    gx, gy, gw, gh = bbox

    group_cnt = _contour_from_points(np.array(hull_pts, dtype=np.float32))

    best_label = None
    best_score = 1e9
    best_trace = None

    ang = -angle_deg
    ca, sa = np.cos(np.radians(ang)), np.sin(np.radians(ang))

    for label, tpts in templates.items():
        t = tpts - 0.5
        rot = np.stack([t[:,0]*ca - t[:,1]*sa, t[:,0]*sa + t[:,1]*ca], axis=1)
        scaled = np.stack([gx + (rot[:,0] + 0.5) * gw, gy + (rot[:,1] + 0.5) * gh], axis=1)
        tc = _contour_from_points(scaled)
        try:
            score = cv2.matchShapes(group_cnt, tc, cv2.CONTOURS_MATCH_I1, 0.0)
        except Exception:
            score = 1e9
        if score < best_score:
            best_score = float(score)
            best_label = label
            best_trace = scaled

    accepted = best_score < 0.6

    # Edge-aware snapping using group mask density (if provided)
    if accepted and group_mask is not None and best_trace is not None:
        # Build edges map (Canny) on the group mask region
        edges = cv2.Canny(group_mask, 50, 150)
        snapped = []
        h, w = edges.shape[:2]
        r = 8  # search radius
        for (px, py) in best_trace.astype(int):
            x0, y0 = int(px), int(py)
            x1, y1 = max(0, x0 - r), max(0, y0 - r)
            x2, y2 = min(w - 1, x0 + r), min(h - 1, y0 + r)
            roi = edges[y1:y2+1, x1:x2+1]
            if roi.size == 0:
                snapped.append([int(px), int(py)])
                continue
            ys, xs = np.where(roi > 0)
            if len(xs) == 0:
                snapped.append([int(px), int(py)])
                continue
            # nearest edge pixel
            xs_world = xs + x1
            ys_world = ys + y1
            d2 = (xs_world - x0) ** 2 + (ys_world - y0) ** 2
            k = int(np.argmin(d2))
            snapped.append([int(xs_world[k]), int(ys_world[k])])
        best_trace = np.array(snapped, dtype=int)

    return {
        "object_label": best_label if accepted else None,
        "match_score": best_score,
        "trace_points": best_trace.astype(int).tolist() if (accepted and best_trace is not None) else None,
    }


# ------------------ CLASSIFICATION ------------------

def _classify_group(img_w: int, img_h: int, hull_pts: List[List[int]], members_idx: List[int], boxes: List[List[int]], areas: List[float], aspects: List[float], perimeters: List[float], all_polygons: List[Dict[str, Any]]) -> Dict[str, Any]:
    m = _shape_metrics(hull_pts, members_idx, boxes, areas, perimeters)
    gx, gy, gw, gh = m["bbox"]
    aspect = (gw / max(1.0, float(gh))) if gh > 0 else 999.0
    angle_abs = abs(m["angle"])  # 0 ~ horizontal
    members = [boxes[i] for i in members_idx]

    # Build density mask for this group using union of member polygons
    mask = np.zeros((img_h, img_w), dtype=np.uint8)
    for k in members_idx:
        pts = np.array(all_polygons[k]["points"], dtype=np.int32)
        cv2.fillPoly(mask, [pts], 255)

    if len(members) >= 3:
        xs = [b[0] + b[2] / 2.0 for b in members]
        ys = [b[1] + b[3] / 2.0 for b in members]
        x_var = np.std(xs) / max(1.0, gw)
        y_span = (max(ys) - min(ys)) / max(1.0, gh)
        if aspect < 0.8 and y_span > 0.6 and x_var < 0.15:
            rail = {"p1": [gx + gw * 0.5, gy + gh - 4], "p2": [gx + gw * 0.5, gy + 4]}
            meta = {"type": "ladder", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": rail}
            guess = _match_real_object(hull_pts, m["angle"], [gx, gy, gw, gh], group_mask=mask)
            meta.update(guess)
            return meta

    if aspect >= 2.6 and angle_abs <= 12 and m["solidity"] >= 0.62:
        rail = {"p1": [gx + 4, gy + gh * 0.5], "p2": [gx + gw - 4, gy + gh * 0.5]}
        meta = {"type": "platform", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": rail}
    elif aspect >= 1.8 and 12 < angle_abs <= 60:
        rail = {"p1": [gx + 4, gy + 4], "p2": [gx + gw - 4, gy + gh - 4]}
        if m["angle"] < 0:
            rail = {"p1": [gx + gw - 4, gy + 4], "p2": [gx + 4, gy + gh - 4]}
        meta = {"type": "slide", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": rail}
    elif aspect >= 3.2 and m["solidity"] < 0.6 and angle_abs <= 18:
        rail = {"p1": [gx + 6, gy + gh * 0.5], "p2": [gx + gw - 6, gy + gh * 0.5]}
        meta = {"type": "bridge", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": rail}
    elif aspect < 0.7 and gh > gw:
        meta = {"type": "pillar", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": None}
    elif (gw * gh) >= (0.06 * img_w * img_h) and m["solidity"] >= 0.65 and aspect < 1.6:
        meta = {"type": "hideout", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": None}
    elif len(members_idx) >= 4 and m["solidity"] < 0.7 and aspect < 1.2:
        meta = {"type": "tree", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": None}
    elif 2.0 <= aspect < 4.0 and 0.55 <= m["solidity"] <= 0.85 and angle_abs <= 18:
        meta = {"type": "ship", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": None}
    elif 1.4 <= m["eccentricity"] <= 3.2 and 1.2 <= m["compactness"] <= 3.5:
        meta = {"type": "whale", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": None}
    elif len(members_idx) >= 5 and m["compactness"] >= 3.8:
        meta = {"type": "castle", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": None}
    elif aspect < 1.0 and len(hull_pts) <= 6 and gh > gw:
        meta = {"type": "mountain", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": None}
    elif aspect >= 2.0 and m["solidity"] < 0.5 and angle_abs <= 15:
        rail = {"p1": [gx + 6, gy + gh * 0.5], "p2": [gx + gw - 6, gy + gh * 0.5]}
        meta = {"type": "river", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": rail}
    else:
        meta = {"type": "blob", "angle": m["angle"], "aspect": aspect, "center": [gx + gw / 2.0, gy + gh / 2.0], "rail": None}

    guess = _match_real_object(hull_pts, m["angle"], [gx, gy, gw, gh], group_mask=mask)
    meta.update(guess)
    return meta


# ------------------ DBSCAN GROUPING ------------------

def _dbscan_dynamic(labels_space: np.ndarray, max_groups: int = 50, sensitivity: str = "normal"):
    if DBSCAN is None:
        return None
    if sensitivity == "tiny":
        eps_candidates = [0.3, 0.4, 0.6, 0.8, 1.0, 1.2]
    elif sensitivity == "aggressive":
        eps_candidates = [0.6, 0.8, 1.0, 1.2, 1.4]
    else:
        eps_candidates = [0.4, 0.6, 0.8, 1.0, 1.2]

    best = None
    best_count = -1
    for eps in eps_candidates:
        clustering = DBSCAN(eps=eps, min_samples=1).fit(labels_space)
        labels = clustering.labels_
        c = len(set([int(l) for l in labels]))
        if c <= max_groups and c > best_count:
            best = labels
            best_count = c
        if c == max_groups:
            break
    return best


def _group_clouds_dbscan_with_meta(img_w: int, img_h: int, centers, areas, aspects, perimeters, polygons, boxes, sensitivity: str = "normal") -> List[Dict]:
    n = len(boxes)
    if n == 0:
        return []
    if DBSCAN is None:
        return []

    cx = np.array([c[0] / float(img_w) for c in centers])
    cy = np.array([c[1] / float(img_h) for c in centers])
    area_arr = np.array(areas)
    loga = np.log(area_arr + 1.0)
    aspect_arr = np.clip(np.array(aspects), 0.2, 5.0)

    def z(v: np.ndarray):
        mu = float(np.mean(v)); sd = float(np.std(v)); return (v - mu) / (sd + 1e-6)

    fx, fy, floga, faspect = 2.3 * z(cx), 2.3 * z(cy), 0.7 * z(loga), 0.7 * z(aspect_arr)
    W = np.stack([fx, fy, floga, faspect], axis=1)

    labels = _dbscan_dynamic(W, max_groups=min(50, n), sensitivity=sensitivity)
    if labels is None:
        labels = DBSCAN(eps=1.0, min_samples=1).fit(W).labels_

    label_to_indices: Dict[int, List[int]] = {}
    for idx, lab in enumerate(labels):
        label_to_indices.setdefault(int(lab), []).append(idx)

    palette = [
        "#60A5FA", "#F59E0B", "#10B981", "#F43F5E", "#8B5CF6",
        "#22D3EE", "#84CC16", "#FB7185", "#A78BFA", "#FBBF24",
        "#34D399", "#F97316", "#06B6D4", "#EF4444", "#14B8A6",
        "#FDE047", "#2563EB", "#BE185D", "#065F46", "#7C3AED",
        "#4B5563", "#EC4899", "#00C853", "#D500F9", "#00B0FF",
        "#FF7043", "#9CCC65", "#26C6DA", "#AB47BC", "#5C6BC0",
        "#FFCA28", "#66BB6A", "#26A69A", "#8D6E63", "#78909C",
        "#FF8A65", "#BA68C8", "#9575CD", "#4DD0E1", "#AED581",
        "#90CAF9", "#81C784", "#FFE082", "#A5D6A7", "#80CBC4",
        "#B39DDB", "#FFAB91", "#9FA8DA", "#E6EE9C", "#80DEEA",
    ]

    comps = list(label_to_indices.values())
    comps.sort(key=lambda idxs: float(np.mean([centers[k][1] for k in idxs])))

    groups: List[Group] = []
    for gi, idxs in enumerate(comps[:50]):
        all_pts = []
        xs, ys, ws, hs = [], [], [], []
        for k in idxs:
            for p in polygons[k]["points"]:
                all_pts.append([p[0], p[1]])
            x, y, bw, bh = boxes[k]
            xs.append(x); ys.append(y); ws.append(bw); hs.append(bh)
        if len(all_pts) < 3:
            x = int(np.min(xs)); y = int(np.min(ys))
            bw = int(np.max([x + w for x, w in zip(xs, ws)]) - x)
            bh = int(np.max([y + h for y, h in zip(ys, hs)]) - y)
            hull_pts = [[x, y], [x + bw, y], [x + bw, y + bh], [x, y + bh]]
        else:
            cnt = np.array(all_pts, dtype=np.int32)
            hull = cv2.convexHull(cnt)
            hull_pts = [[int(pt[0][0]), int(pt[0][1])] for pt in hull]

        meta = _classify_group(img_w, img_h, hull_pts, idxs, boxes, areas, aspects, perimeters, polygons)

        gx = int(np.min([p[0] for p in hull_pts])); gy = int(np.min([p[1] for p in hull_pts]))
        gw = int(np.max([p[0] for p in hull_pts]) - gx); gh = int(np.max([p[1] for p in hull_pts]) - gy)
        color = palette[gi % len(palette)]
        group = Group(
            id=gi,
            color=color,
            layer=gi,
            polygon=Polygon(points=hull_pts),
            box=[gx, gy, gw, gh],
            members=idxs,
            meta=meta,
        )
        groups.append(group)

    return [g.model_dump() for g in groups]


# ------------------ ROUTES ------------------
@api_router.get("/")
async def root():
    return {"message": "Hello World"}


@api_router.post("/status", response_model=StatusCheck)
async def create_status_check(input: StatusCheckCreate):
    status_dict = input.dict()
    status_obj = StatusCheck(**status_dict)
    _ = await db.status_checks.insert_one(status_obj.model_dump())
    return status_obj


@api_router.get("/status", response_model=List[StatusCheck])
async def get_status_checks():
    status_checks = await db.status_checks.find().to_list(1000)
    return [StatusCheck(**status_check) for status_check in status_checks]


@api_router.post("/clouds/segment", response_model=SegmentResponse)
async def segment_clouds(payload: SegmentRequest):
    img = _decode_base64_image_to_bgr(payload.image_base64)
    result = _segment_clouds(img, min_area=payload.min_area or 1200, sensitivity=(payload.sensitivity or "normal"))
    return SegmentResponse(**result)


@api_router.post("/clouds/save", response_model=CloudDoc)
async def save_cloud(payload: CloudSaveRequest):
    if len(_strip_base64_prefix(payload.image_base64)) > 10_000_000:
        raise HTTPException(status_code=413, detail="Image too large")
    doc = CloudDoc(image_base64=payload.image_base64, polygons=payload.polygons, meta=payload.meta)
    await db.cloud_captures.insert_one(doc.model_dump())
    return doc


@api_router.get("/clouds", response_model=List[CloudDoc])
async def list_clouds():
    docs = await db.cloud_captures.find().sort("created_at", -1).to_list(200)
    return [CloudDoc(**d) for d in docs]


@api_router.get("/clouds/{doc_id}", response_model=CloudDoc)
async def get_cloud(doc_id: str):
    doc = await db.cloud_captures.find_one({"id": doc_id})
    if not doc:
        raise HTTPException(status_code=404, detail="Not found")
    return CloudDoc(**doc)


# Character Library CRUD
@api_router.post("/characters", response_model=CharacterConfig)
async def create_character(cfg: CharacterConfig):
    await db.character_library.insert_one(cfg.model_dump())
    return cfg


@api_router.get("/characters", response_model=List[CharacterConfig])
async def list_characters():
    docs = await db.character_library.find().sort("created_at", -1).to_list(200)
    return [CharacterConfig(**d) for d in docs]


@api_router.get("/characters/{cid}", response_model=CharacterConfig)
async def get_character(cid: str):
    doc = await db.character_library.find_one({"id": cid})
    if not doc:
        raise HTTPException(status_code=404, detail="Not found")
    return CharacterConfig(**doc)


@api_router.put("/characters/{cid}", response_model=CharacterConfig)
async def update_character(cid: str, cfg: CharacterConfig):
    cfg.id = cid
    await db.character_library.update_one({"id": cid}, {"$set": cfg.model_dump()}, upsert=True)
    return cfg


@api_router.delete("/characters/{cid}")
async def delete_character(cid: str):
    await db.character_library.delete_one({"id": cid})
    return {"deleted": True}


# Include the router in the main app
app.include_router(api_router)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

@app.on_event("shutdown")
async def shutdown_db_client():
    client.close()