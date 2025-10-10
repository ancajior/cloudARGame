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


def _perimeter(points: np.ndarray) -> float:
    pts = points.astype(np.float32)
    diffs = np.diff(np.vstack([pts, pts[0]]), axis=0)
    seglens = np.sqrt((diffs[:, 0] ** 2) + (diffs[:, 1] ** 2))
    return float(np.sum(seglens))


def _resample_closed_poly(points: np.ndarray, target_n: int) -> np.ndarray:
    """Uniformly resample a closed polygon to target_n vertices.
    points: Nx2 array (float or int). Returns int Nx2 array.
    """
    pts = points.astype(np.float32)
    # Build cumulative lengths
    diffs = np.diff(np.vstack([pts, pts[0]]), axis=0)
    seglens = np.sqrt((diffs[:, 0] ** 2) + (diffs[:, 1] ** 2))
    total = float(np.sum(seglens))
    if total <= 1e-6 or len(pts) < 2:
        return points.astype(int)
    cum = np.cumsum(seglens)
    cum = np.hstack([[0.0], cum])  # len = len(pts)+1
    # Sample distances (exclude final point equal to total to avoid duplicate of first)
    step = total / target_n
    samples = np.linspace(0.0, total - 1e-6, target_n)
    res = []
    for s in samples:
        # find segment
        idx = np.searchsorted(cum, s, side='right') - 1
        idx = max(0, min(idx, len(pts) - 1))
        seg_start = cum[idx]
        seg_len = seglens[idx]
        t = 0.0 if seg_len <= 1e-6 else (s - seg_start) / seg_len
        p0 = pts[idx]
        p1 = pts[(idx + 1) % len(pts)]
        p = (1 - t) * p0 + t * p1
        res.append([int(round(p[0])), int(round(p[1]))])
    return np.array(res, dtype=int)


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
        # Slightly tighter base approximation, then densify (+50 vertices)
        epsilon = 0.008 * peri
        approx = cv2.approxPolyDP(cnt, epsilon, True)  # Nx1x2
        approx_pts = approx.reshape(-1, 2)
        target_n = 25  # fixed number of vertices per polygon for closer silhouettes
        dense_pts = _resample_closed_poly(approx_pts, target_n)

        x, y, bw, bh = cv2.boundingRect(dense_pts)
        polygons.append({"points": dense_pts.astype(int).tolist()})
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

# ... rest of the file remains unchanged ...