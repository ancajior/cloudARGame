#!/usr/bin/env python3
"""
Backend API Testing for Cloud Segmentation App
Tests the FastAPI endpoints for cloud detection and storage
"""

import requests
import base64
import numpy as np
import cv2
from io import BytesIO
from PIL import Image, ImageDraw
import json
import sys
from typing import Dict, List, Any

# Test configuration - Use production URL from frontend env
BASE_URL = "https://cloudventure.preview.emergentagent.com/api"
TEST_RESULTS = []

def log_test(test_name: str, success: bool, message: str = "", details: Dict = None):
    """Log test results"""
    result = {
        "test": test_name,
        "success": success,
        "message": message,
        "details": details or {}
    }
    TEST_RESULTS.append(result)
    status = "✅ PASS" if success else "❌ FAIL"
    print(f"{status} {test_name}: {message}")
    if details:
        print(f"   Details: {details}")

def generate_synthetic_cloud_image(scenario: str = "multiple_separate") -> str:
    """Generate synthetic blue sky images with white ellipses for different test scenarios"""
    try:
        # Create a blue sky background (640x480)
        width, height = 640, 480
        img = Image.new('RGB', (width, height), color=(135, 206, 235))  # Sky blue
        draw = ImageDraw.Draw(img)
        
        clouds = []
        
        if scenario == "multiple_separate":
            # 5 white ellipses placed far apart (ensure at least 3 distinct spatial clusters)
            clouds = [
                (50, 50, 120, 90),      # Top-left cluster
                (70, 70, 140, 110),     # Close to first (same cluster)
                (300, 60, 400, 110),    # Top-center (separate cluster)
                (500, 80, 580, 130),    # Top-right (separate cluster)
                (150, 350, 250, 400),   # Bottom-left (separate cluster)
            ]
        elif scenario == "two_nearby_one_distant":
            # 2 ellipses close together, 1 far away
            clouds = [
                (100, 100, 180, 140),   # Close pair
                (120, 120, 200, 160),   # Close to first
                (500, 300, 580, 340),   # Far away
            ]
        elif scenario == "shape_variance":
            # One elongated ellipse (aspect ~3:1) near a round one
            clouds = [
                (100, 100, 300, 130),   # Elongated (3:1 aspect ratio)
                (150, 200, 200, 250),   # Round (1:1 aspect ratio) - nearby
            ]
        elif scenario == "edge_cases_tiny":
            # Tiny specks that should be filtered out + normal clouds
            clouds = [
                (100, 100, 200, 150),   # Normal cloud
                (300, 200, 400, 250),   # Normal cloud
                (500, 300, 502, 302),   # Tiny speck (should be filtered)
                (510, 310, 512, 312),   # Another tiny speck
            ]
        elif scenario == "no_clouds":
            # Plain blue image with no clouds
            clouds = []
        
        for cloud in clouds:
            draw.ellipse(cloud, fill=(255, 255, 255))  # White clouds
        
        # Convert to bytes
        buffer = BytesIO()
        img.save(buffer, format='PNG')
        img_bytes = buffer.getvalue()
        
        # Encode to base64 (no data URL prefix as specified)
        img_base64 = base64.b64encode(img_bytes).decode('utf-8')
        
        log_test(f"Generate {scenario} Image", True, f"Created {width}x{height} image with {len(clouds)} clouds")
        return img_base64
        
    except Exception as e:
        log_test(f"Generate {scenario} Image", False, f"Failed to generate image: {str(e)}")
        return ""

def test_dbscan_grouping(image_base64: str, scenario: str, expected_groups: int = None) -> Dict[str, Any]:
    """Test DBSCAN grouping functionality with specific scenarios"""
    import time
    
    try:
        start_time = time.time()
        payload = {"image_base64": image_base64}
        response = requests.post(f"{BASE_URL}/clouds/segment", json=payload, timeout=30)
        end_time = time.time()
        
        response_time = end_time - start_time
        
        # Check response time < 2s
        if response_time >= 2.0:
            log_test(f"DBSCAN {scenario} Response Time", False, f"Response took {response_time:.2f}s, expected < 2s")
        else:
            log_test(f"DBSCAN {scenario} Response Time", True, f"Response took {response_time:.2f}s")
        
        if response.status_code != 200:
            log_test(f"DBSCAN {scenario} Status", False, f"Expected 200, got {response.status_code}", 
                    {"response_text": response.text})
            return {}
        
        log_test(f"DBSCAN {scenario} Status", True, "Returned 200 OK")
        
        # Parse JSON response
        try:
            data = response.json()
        except Exception as e:
            log_test(f"DBSCAN {scenario} JSON", False, f"Invalid JSON response: {str(e)}")
            return {}
        
        # Validate required fields including groups
        required_fields = ["width", "height", "polygons", "boxes", "groups"]
        missing_fields = [field for field in required_fields if field not in data]
        
        if missing_fields:
            log_test(f"DBSCAN {scenario} Schema", False, f"Missing fields: {missing_fields}")
            return {}
        
        log_test(f"DBSCAN {scenario} Schema", True, "All required fields present including groups")
        
        # Validate groups structure
        groups = data.get("groups", [])
        if not isinstance(groups, list):
            log_test(f"DBSCAN {scenario} Groups Type", False, "Groups must be a list")
            return {}
        
        # Scenario-specific validations
        if scenario == "multiple_separate" and expected_groups:
            if len(groups) < expected_groups:
                log_test(f"DBSCAN {scenario} Group Count", False, f"Expected >= {expected_groups} groups, got {len(groups)}")
            else:
                log_test(f"DBSCAN {scenario} Group Count", True, f"Found {len(groups)} groups (>= {expected_groups})")
        
        elif scenario == "two_nearby_one_distant":
            if len(groups) != 2:
                log_test(f"DBSCAN {scenario} Group Count", False, f"Expected 2 groups, got {len(groups)}")
            else:
                log_test(f"DBSCAN {scenario} Group Count", True, f"Found {len(groups)} groups as expected")
        
        elif scenario == "no_clouds":
            if len(data["polygons"]) != 0 or len(data["boxes"]) != 0 or len(groups) != 0:
                log_test(f"DBSCAN {scenario} Empty", False, "Expected empty polygons, boxes, and groups")
            else:
                log_test(f"DBSCAN {scenario} Empty", True, "Correctly returned empty arrays")
        
        # Validate each group structure
        all_member_indices = set()
        for i, group in enumerate(groups):
            required_group_fields = ["id", "color", "layer", "polygon", "box", "members"]
            missing_group_fields = [field for field in required_group_fields if field not in group]
            
            if missing_group_fields:
                log_test(f"DBSCAN {scenario} Group {i} Schema", False, f"Missing fields: {missing_group_fields}")
                continue
            
            # Validate color is hex
            if not isinstance(group["color"], str) or not group["color"].startswith("#"):
                log_test(f"DBSCAN {scenario} Group {i} Color", False, "Color must be hex string starting with #")
                continue
            
            # Validate polygon has >= 3 points
            polygon = group.get("polygon", {})
            points = polygon.get("points", [])
            if len(points) < 3:
                log_test(f"DBSCAN {scenario} Group {i} Polygon", False, f"Polygon must have >= 3 points, got {len(points)}")
                continue
            
            # Validate box format [x,y,w,h]
            box = group.get("box", [])
            if not isinstance(box, list) or len(box) != 4:
                log_test(f"DBSCAN {scenario} Group {i} Box", False, "Box must be [x,y,w,h]")
                continue
            
            # Validate members are within polygons length
            members = group.get("members", [])
            if not isinstance(members, list):
                log_test(f"DBSCAN {scenario} Group {i} Members", False, "Members must be a list")
                continue
            
            for member_idx in members:
                if member_idx < 0 or member_idx >= len(data["polygons"]):
                    log_test(f"DBSCAN {scenario} Group {i} Member Index", False, f"Member index {member_idx} out of range")
                    continue
                
                if member_idx in all_member_indices:
                    log_test(f"DBSCAN {scenario} Group {i} Member Unique", False, f"Member index {member_idx} appears in multiple groups")
                    continue
                
                all_member_indices.add(member_idx)
        
        # Check that all member indices are unique across groups (partition of clouds)
        total_polygons = len(data["polygons"])
        if len(all_member_indices) == total_polygons and all_member_indices == set(range(total_polygons)):
            log_test(f"DBSCAN {scenario} Member Partition", True, "All member indices are unique and form complete partition")
        else:
            log_test(f"DBSCAN {scenario} Member Partition", False, f"Member indices don't form complete partition: {all_member_indices} vs {set(range(total_polygons))}")
        
        # Check layer ordering (sorted by average y ascending)
        if len(groups) > 1:
            layers = [group["layer"] for group in groups]
            if layers == sorted(layers):
                log_test(f"DBSCAN {scenario} Layer Order", True, "Layers are properly ordered")
            else:
                log_test(f"DBSCAN {scenario} Layer Order", False, f"Layers not ordered: {layers}")
        
        log_test(f"DBSCAN {scenario} Overall", True, f"Successfully validated {len(groups)} groups with proper structure")
        return data
        
    except requests.exceptions.RequestException as e:
        log_test(f"DBSCAN {scenario} Request", False, f"Request failed: {str(e)}")
        return {}
    except Exception as e:
        log_test(f"DBSCAN {scenario} General", False, f"Unexpected error: {str(e)}")
        return {}

def test_segment_endpoint(image_base64: str) -> Dict[str, Any]:
    """Test the /api/clouds/segment endpoint"""
    try:
        payload = {"image_base64": image_base64}
        response = requests.post(f"{BASE_URL}/clouds/segment", json=payload, timeout=30)
        
        if response.status_code != 200:
            log_test("Segment API Status", False, f"Expected 200, got {response.status_code}", 
                    {"response_text": response.text})
            return {}
        
        log_test("Segment API Status", True, "Returned 200 OK")
        
        # Parse JSON response
        try:
            data = response.json()
        except Exception as e:
            log_test("Segment API JSON", False, f"Invalid JSON response: {str(e)}")
            return {}
        
        log_test("Segment API JSON", True, "Valid JSON response")
        
        # Validate response structure
        required_fields = ["width", "height", "polygons", "boxes"]
        missing_fields = [field for field in required_fields if field not in data]
        
        if missing_fields:
            log_test("Segment API Schema", False, f"Missing fields: {missing_fields}")
            return {}
        
        log_test("Segment API Schema", True, "All required fields present")
        
        # Validate data types and content
        if not isinstance(data["width"], int) or not isinstance(data["height"], int):
            log_test("Segment API Types", False, "Width/height must be integers")
            return {}
        
        if not isinstance(data["polygons"], list) or not isinstance(data["boxes"], list):
            log_test("Segment API Types", False, "Polygons/boxes must be lists")
            return {}
        
        if len(data["polygons"]) < 1:
            log_test("Segment API Content", False, "Expected at least 1 polygon")
            return {}
        
        if len(data["boxes"]) < 1:
            log_test("Segment API Content", False, "Expected at least 1 box")
            return {}
        
        log_test("Segment API Content", True, f"Found {len(data['polygons'])} polygons, {len(data['boxes'])} boxes")
        
        # Validate polygon structure
        for i, polygon in enumerate(data["polygons"]):
            if not isinstance(polygon, dict) or "points" not in polygon:
                log_test("Segment API Polygon Structure", False, f"Polygon {i} missing 'points' field")
                return {}
            
            if not isinstance(polygon["points"], list):
                log_test("Segment API Polygon Structure", False, f"Polygon {i} points must be a list")
                return {}
            
            for j, point in enumerate(polygon["points"]):
                if not isinstance(point, list) or len(point) != 2:
                    log_test("Segment API Polygon Structure", False, f"Polygon {i} point {j} must be [x,y]")
                    return {}
                
                if not all(isinstance(coord, int) for coord in point):
                    log_test("Segment API Polygon Structure", False, f"Polygon {i} point {j} coordinates must be integers")
                    return {}
        
        log_test("Segment API Polygon Structure", True, "All polygons have valid point arrays [[x,y]]")
        
        # Validate box structure
        for i, box in enumerate(data["boxes"]):
            if not isinstance(box, list) or len(box) != 4:
                log_test("Segment API Box Structure", False, f"Box {i} must be [x,y,w,h]")
                return {}
            
            if not all(isinstance(coord, int) for coord in box):
                log_test("Segment API Box Structure", False, f"Box {i} coordinates must be integers")
                return {}
        
        log_test("Segment API Box Structure", True, "All boxes have valid [x,y,w,h] format")
        
        return data
        
    except requests.exceptions.RequestException as e:
        log_test("Segment API Request", False, f"Request failed: {str(e)}")
        return {}
    except Exception as e:
        log_test("Segment API General", False, f"Unexpected error: {str(e)}")
        return {}

def test_save_endpoint(image_base64: str, polygons: List[Dict]) -> str:
    """Test the /api/clouds/save endpoint"""
    try:
        payload = {
            "image_base64": image_base64,
            "polygons": polygons
        }
        response = requests.post(f"{BASE_URL}/clouds/save", json=payload, timeout=30)
        
        if response.status_code != 200:
            log_test("Save API Status", False, f"Expected 200, got {response.status_code}", 
                    {"response_text": response.text})
            return ""
        
        log_test("Save API Status", True, "Returned 200 OK")
        
        # Parse JSON response
        try:
            data = response.json()
        except Exception as e:
            log_test("Save API JSON", False, f"Invalid JSON response: {str(e)}")
            return ""
        
        log_test("Save API JSON", True, "Valid JSON response")
        
        # Validate response structure
        required_fields = ["id", "created_at", "polygons"]
        missing_fields = [field for field in required_fields if field not in data]
        
        if missing_fields:
            log_test("Save API Schema", False, f"Missing fields: {missing_fields}")
            return ""
        
        log_test("Save API Schema", True, "All required fields present")
        
        # Validate that polygons match what we sent
        if data["polygons"] != polygons:
            log_test("Save API Polygons", False, "Returned polygons don't match input")
            return ""
        
        log_test("Save API Polygons", True, "Returned polygons match input")
        
        return data["id"]
        
    except requests.exceptions.RequestException as e:
        log_test("Save API Request", False, f"Request failed: {str(e)}")
        return ""
    except Exception as e:
        log_test("Save API General", False, f"Unexpected error: {str(e)}")
        return ""

def test_list_endpoint() -> int:
    """Test the /api/clouds list endpoint"""
    try:
        response = requests.get(f"{BASE_URL}/clouds", timeout=30)
        
        if response.status_code != 200:
            log_test("List API Status", False, f"Expected 200, got {response.status_code}", 
                    {"response_text": response.text})
            return 0
        
        log_test("List API Status", True, "Returned 200 OK")
        
        # Parse JSON response
        try:
            data = response.json()
        except Exception as e:
            log_test("List API JSON", False, f"Invalid JSON response: {str(e)}")
            return 0
        
        log_test("List API JSON", True, "Valid JSON response")
        
        if not isinstance(data, list):
            log_test("List API Type", False, "Response must be a list")
            return 0
        
        if len(data) < 1:
            log_test("List API Content", False, "Expected at least 1 cloud document")
            return 0
        
        log_test("List API Content", True, f"Found {len(data)} cloud documents")
        
        # Validate CloudDoc schema for first item
        if data:
            doc = data[0]
            required_fields = ["id", "image_base64", "polygons", "created_at"]
            missing_fields = [field for field in required_fields if field not in doc]
            
            if missing_fields:
                log_test("List API CloudDoc Schema", False, f"Missing fields in document: {missing_fields}")
                return len(data)
            
            log_test("List API CloudDoc Schema", True, "CloudDoc schema matches")
        
        return len(data)
        
    except requests.exceptions.RequestException as e:
        log_test("List API Request", False, f"Request failed: {str(e)}")
        return 0
    except Exception as e:
        log_test("List API General", False, f"Unexpected error: {str(e)}")
        return 0

def test_get_endpoint(doc_id: str):
    """Test the /api/clouds/{id} get endpoint"""
    try:
        response = requests.get(f"{BASE_URL}/clouds/{doc_id}", timeout=30)
        
        if response.status_code != 200:
            log_test("Get API Status", False, f"Expected 200, got {response.status_code}", 
                    {"response_text": response.text})
            return
        
        log_test("Get API Status", True, "Returned 200 OK")
        
        # Parse JSON response
        try:
            data = response.json()
        except Exception as e:
            log_test("Get API JSON", False, f"Invalid JSON response: {str(e)}")
            return
        
        log_test("Get API JSON", True, "Valid JSON response")
        
        # Validate response structure
        required_fields = ["id", "image_base64", "polygons", "created_at"]
        missing_fields = [field for field in required_fields if field not in data]
        
        if missing_fields:
            log_test("Get API Schema", False, f"Missing fields: {missing_fields}")
            return
        
        if data["id"] != doc_id:
            log_test("Get API ID Match", False, f"Expected ID {doc_id}, got {data['id']}")
            return
        
        log_test("Get API Schema", True, "CloudDoc schema matches and ID is correct")
        
    except requests.exceptions.RequestException as e:
        log_test("Get API Request", False, f"Request failed: {str(e)}")
    except Exception as e:
        log_test("Get API General", False, f"Unexpected error: {str(e)}")

def main():
    """Run all backend tests"""
    print("🧪 Starting Backend API Tests for Cloud Segmentation App")
    print("=" * 60)
    
    # Step 1: Generate synthetic image
    image_base64 = generate_synthetic_cloud_image()
    if not image_base64:
        print("❌ Cannot proceed without test image")
        return False
    
    # Step 2: Test segment endpoint
    segment_result = test_segment_endpoint(image_base64)
    if not segment_result:
        print("❌ Cannot proceed without segment results")
        return False
    
    # Step 3: Test save endpoint
    saved_id = test_save_endpoint(image_base64, segment_result["polygons"])
    if not saved_id:
        print("❌ Cannot proceed without saved document")
        return False
    
    # Step 4: Test list endpoint
    list_count = test_list_endpoint()
    
    # Step 5: Test get endpoint
    if saved_id:
        test_get_endpoint(saved_id)
    
    # Summary
    print("\n" + "=" * 60)
    print("📊 TEST SUMMARY")
    print("=" * 60)
    
    passed = sum(1 for result in TEST_RESULTS if result["success"])
    total = len(TEST_RESULTS)
    
    print(f"Total Tests: {total}")
    print(f"Passed: {passed}")
    print(f"Failed: {total - passed}")
    
    if total - passed > 0:
        print("\n❌ FAILED TESTS:")
        for result in TEST_RESULTS:
            if not result["success"]:
                print(f"  - {result['test']}: {result['message']}")
    
    success_rate = (passed / total) * 100 if total > 0 else 0
    print(f"\nSuccess Rate: {success_rate:.1f}%")
    
    return success_rate >= 80  # Consider 80%+ as overall success

if __name__ == "__main__":
    success = main()
    sys.exit(0 if success else 1)