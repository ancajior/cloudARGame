from fastapi import FastAPI, APIRouter, HTTPException
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
import os
import logging
from pathlib import Path
from pydantic import BaseModel, Field
from typing import List, Optional, Dict
import uuid
from datetime import datetime
import base64
import numpy as np

# Try importing cv2; if unavailable, raise descriptive error on use
try:
    import cv2  # type: ignore
except Exception:  # pragma: no cover - handled at runtime
    cv2 = None  # fallback; we'll validate in endpoint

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

class SegmentRequest(BaseModel):
    image_base64: str
    min_area: Optional[int] = 1200  # filter tiny blobs

class SegmentResponse(BaseModel):
    width: int
    height: int
    polygons: List[Polygon]
    boxes: List[List[int]]  # [x, y, w, h]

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

    # Sort by area (desc) for consistency
    boxes_sorted = sorted(boxes, key=lambda b: b[2] * b[3], reverse=True)
    # keep polygons order consistent with boxes by simple heuristic (bounding box match)
    # For simplicity we won't reorder polygons since draw order doesn't matter much in v1

    return {
        "width": int(w),
        "height": int(h),
        "polygons": polygons,
        "boxes": boxes_sorted,
    }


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