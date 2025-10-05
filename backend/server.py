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


def _segment_clouds(img_bgr, min_area: int = 1200):
    # Convert to grayscale and threshold using Otsu; clouds ~ bright regions
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    # threshold to get bright clouds
    _, thresh = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    # post-process: open to remove noise
    kernel = np.ones((3, 3), np.uint8)
    opened = cv2.morphologyEx(thresh, cv2.MORPH_OPEN, kernel, iterations=1)

    # Find contours
    contours, _ = cv2.findContours(opened, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    h, w = opened.shape[:2]
    polygons = []
    boxes = []

    # collect features for grouping
    centers = []
    areas = []
    aspects = []

    for cnt in contours:
        area = cv2.contourArea(cnt)
        if area < max(50, min_area):
            continue
        # Approximate polygon
        peri = cv2.arcLength(cnt, True)
        epsilon = 0.01 * peri
        approx = cv2.approxPolyDP(cnt, epsilon, True)
        pts = [[int(p[0][0]), int(p[0][1])] for p in approx]
        x, y, bw, bh = cv2.boundingRect(cnt)
        polygons.append({"points": pts})
        boxes.append([int(x), int(y), int(bw), int(bh)])
        cx, cy = x + bw / 2.0, y + bh / 2.0
        centers.append((cx, cy))
        areas.append(max(1.0, float(area)))
        aspects.append(bw / max(1.0, float(bh)))

    # Sort by area (desc) for consistency
    boxes_sorted_idx = list(range(len(boxes)))
    boxes_sorted_idx.sort(key=lambda i: boxes[i][2] * boxes[i][3], reverse=True)
    boxes = [boxes[i] for i in boxes_sorted_idx]
    polygons = [polygons[i] for i in boxes_sorted_idx]
    centers = [centers[i] for i in boxes_sorted_idx]
    areas = [areas[i] for i in boxes_sorted_idx]
    aspects = [aspects[i] for i in boxes_sorted_idx]

    groups = _group_clouds_dbscan_with_meta(w, h, centers, areas, aspects, polygons, boxes)

    return {
        "width": int(w),
        "height": int(h),
        "polygons": polygons,
        "boxes": boxes,
        "groups": groups,
    }


def _pca_orientation(points: np.ndarray) -> float:
    # points: Nx2 array
    pts = points.astype(np.float32)
    # center
    mean = np.mean(pts, axis=0)
    centered = pts - mean
    cov = np.cov(centered.T)
    # eigenvectors
    eigvals, eigvecs = np.linalg.eigh(cov)
    # principal component is eigenvector of largest eigenvalue
    idx = np.argmax(eigvals)
    v = eigvecs[:, idx]
    angle = np.degrees(np.arctan2(v[1], v[0]))  # -180..180
    # normalize to -90..90
    if angle < -90:
        angle += 180
    if angle > 90:
        angle -= 180
    return float(angle)


def _group_clouds_dbscan_with_meta(img_w: int, img_h: int, centers, areas, aspects, polygons, boxes) -> List[Dict]:
    n = len(boxes)
    if n == 0:
        return []
    if DBSCAN is None:
        return []

    # Build standardized features
    cx = np.array([c[0] / float(img_w) for c in centers])
    cy = np.array([c[1] / float(img_h) for c in centers])
    area_arr = np.array(areas)
    loga = np.log(area_arr + 1.0)
    aspect_arr = np.clip(np.array(aspects), 0.2, 5.0)

    def z(v: np.ndarray):
        mu = float(np.mean(v)); sd = float(np.std(v)); return (v - mu) / (sd + 1e-6)

    fx, fy, floga, faspect = 2.0 * z(cx), 2.0 * z(cy), 0.7 * z(loga), 0.7 * z(aspect_arr)
    W = np.stack([fx, fy, floga, faspect], axis=1)

    clustering = DBSCAN(eps=1.6, min_samples=1).fit(W)
    labels = clustering.labels_

    label_to_indices: Dict[int, List[int]] = {}
    for idx, lab in enumerate(labels):
        label_to_indices.setdefault(int(lab), []).append(idx)

    palette = [
        "#60A5FA", "#F59E0B", "#10B981", "#F43F5E", "#8B5CF6",
        "#22D3EE", "#84CC16", "#FB7185", "#A78BFA", "#FBBF24",
    ]

    groups: List[Group] = []
    comps = list(label_to_indices.values())
    # sort by average y for layering
    comps.sort(key=lambda idxs: float(np.mean([centers[k][1] for k in idxs])))

    for gi, idxs in enumerate(comps):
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

        gx = int(np.min([p[0] for p in hull_pts])); gy = int(np.min([p[1] for p in hull_pts]))
        gw = int(np.max([p[0] for p in hull_pts]) - gx); gh = int(np.max([p[1] for p in hull_pts]) - gy)

        # classify structure
        aspect = (gw / max(1.0, float(gh))) if gh > 0 else 999.0
        pts_arr = np.array(hull_pts, dtype=np.float32)
        angle = _pca_orientation(pts_arr)  # -90..90 (0 ~ horizontal)
        angle_abs = abs(angle)
        # heuristics
        if aspect >= 2.2 and angle_abs <= 15:
            stype = "platform"  # trampoline-like
            # rail left-right along center
            rail = {
                "p1": [gx + 4, gy + gh * 0.5],
                "p2": [gx + gw - 4, gy + gh * 0.5],
            }
        elif aspect >= 2.0 and 15 < angle_abs <= 60:
            stype = "slide"
            # rail from top-most projected end to other end
            if angle >= 0:
                rail = {"p1": [gx + 4, gy + 4], "p2": [gx + gw - 4, gy + gh - 4]}
            else:
                rail = {"p1": [gx + gw - 4, gy + 4], "p2": [gx + 4, gy + gh - 4]}
        elif aspect < 0.7:
            stype = "pillar"
            rail = None
        elif gw * gh >= (0.06 * img_w * img_h):
            stype = "hideout"
            rail = None
        else:
            stype = "blob"
            rail = None

        color = palette[gi % len(palette)]
        group = Group(
            id=gi,
            color=color,
            layer=gi,
            polygon=Polygon(points=hull_pts),
            box=[gx, gy, gw, gh],
            members=idxs,
            meta={
                "type": stype,
                "angle": angle,
                "aspect": aspect,
                "center": [gx + gw / 2.0, gy + gh / 2.0],
                "rail": rail,
            },
        )
        groups.append(group)

    return [g.model_dump() for g in groups]


# Routes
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
    result = _segment_clouds(img, min_area=payload.min_area or 1200)
    return SegmentResponse(**result)


@api_router.post("/clouds/save", response_model=CloudDoc)
async def save_cloud(payload: CloudSaveRequest):
    # Basic validation: limit size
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