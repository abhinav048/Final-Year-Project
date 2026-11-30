"""
FastAPI ML Service for SeedSure AI-Powered Seed Quality Assessment
Serves the Vision Transformer (ViT-B/16) soybean defect classification model.
"""

import datetime
import hashlib
import json
from collections import OrderedDict
from typing import Dict, List, Optional, Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from model import (
    MODEL_VERSION,
    CLASSES,
    CheckpointMissingError,
    get_classifier,
)
from scoring import (
    QUALITY_WEIGHTS,
    RESEARCH_DISCLAIMER,
    calculate_visual_quality_score,
)

app = FastAPI(
    title="SeedSure ViT Seed Quality Inference API",
    version="1.0.0",
    description="Vision Transformer (ViT-B/16) Inference Service for Agricultural Seed Quality Assessment",
)

_cached_reports: OrderedDict[tuple[str, str], Dict[str, Any]] = OrderedDict()


@app.get("/api/ml/seed/health")
async def health_check():
    """Returns ML service operational status, hardware device, and checkpoint availability."""
    classifier = get_classifier()
    status_info = classifier.get_status()
    return {
        "status": "ok" if status_info["checkpoint_available"] else "degraded",
        "service": "SeedSure-ViT-ML-Service",
        **status_info
    }


@app.post("/api/ml/seed/analyze")
async def analyze_seeds(
    batchId: str = Form(...),
    cropType: str = Form(...),
    variety: Optional[str] = Form("Soybean"),
    sellerAddress: Optional[str] = Form("0x0"),
    images: List[UploadFile] = File(...),
):
    """
    Accepts batch metadata and multiple seed images.
    Executes real ViT-B/16 PyTorch inference and calculates AI Visual Seed Quality Score.
    """
    # 1. Crop type validation (§4: Initially enable ViT assessment ONLY for soybean)
    normalized_crop = cropType.strip().lower()
    if normalized_crop not in ["soybean", "soybeans", "oilseeds - soybean"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="AI visual assessment is currently available only for soybean seeds."
        )

    # 2. Image volume validation
    if not 1 <= len(images) <= 25:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Submit between 1 and 25 seed photographs."
        )

    if len(batchId) > 128 or len(sellerAddress or "") > 64 or len(variety or "") > 128:
        raise HTTPException(status_code=400, detail="Assessment fields exceed their limits.")

    # 3. Checkpoint availability validation (§3: Do not generate fake predictions)
    classifier = get_classifier()
    if not classifier.is_checkpoint_available():
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "success": False,
                "code": "CHECKPOINT_REQUIRED",
                "status": "CHECKPOINT_REQUIRED",
                "error": (
                    f"Vision Transformer trained checkpoint 'best_vit.pth' is required. "
                    f"Place the trained weights file in '{classifier.weights_path}'. "
                    "In accordance with IEEE research integrity guidelines, fake or simulated predictions are prohibited."
                ),
                "checkpointAvailable": False,
                "weightsPath": str(classifier.weights_path),
                "instructions": "Copy 'best_vit.pth' to the ml_service/models/ directory and reload."
            }
        )

    # 4. Process each image through ViT model
    predictions = []
    class_counts = {c: 0 for c in CLASSES}
    seen_hashes = set()

    for idx, img_file in enumerate(images):
        content = await img_file.read(5 * 1024 * 1024 + 1)
        
        # Check size (max 5 MB)
        if len(content) > 5 * 1024 * 1024:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Image '{img_file.filename}' exceeds 5 MB limit."
            )

        # Duplicate detection using SHA-256
        img_hash = hashlib.sha256(content).hexdigest()
        if img_hash in seen_hashes:
            continue
        seen_hashes.add(img_hash)

        image_id = f"IMG_{batchId}_{idx+1:03d}"
        try:
            pred = classifier.predict_image(content, image_id)
            predictions.append(pred)
            class_counts[pred["predictedClass"]] += 1
        except Exception as e:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Inference error on image '{img_file.filename}': {str(e)}"
            )

    if len(predictions) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No valid unique images could be analyzed."
        )

    # 5. Calculate AI Visual Seed Quality Score using formula (§5)
    score, category, distribution = calculate_visual_quality_score(class_counts, len(predictions))

    assessed_at = datetime.datetime.now(datetime.timezone.utc).isoformat()

    # Generate canonical batch report payload
    report_data = {
        "batchId": batchId,
        "cropType": "Soybean",
        "variety": variety,
        "sellerAddress": sellerAddress,
        "visualQualityScore": score,
        "qualityCategory": category,
        "totalImagesAnalyzed": len(predictions),
        "classDistribution": distribution,
        "classCounts": class_counts,
        "qualityWeights": QUALITY_WEIGHTS,
        "predictions": predictions,
        "modelVersion": MODEL_VERSION,
        "assessedAt": assessed_at,
        "disclaimer": RESEARCH_DISCLAIMER
    }

    # Generate content hash of the quality report
    report_json_str = json.dumps(report_data, sort_keys=True)
    report_hash = "0x" + hashlib.sha256(report_json_str.encode("utf-8")).hexdigest()
    report_cid = f"bafybeireport_{hashlib.sha256(report_json_str.encode('utf-8')).hexdigest()[:24]}"
    
    report_data["reportCID"] = report_cid
    report_data["reportHash"] = report_hash

    cache_key = (sellerAddress or "", batchId)
    _cached_reports[cache_key] = report_data
    _cached_reports.move_to_end(cache_key)
    if len(_cached_reports) > 32:
        _cached_reports.popitem(last=False)

    return {
        "success": True,
        "data": report_data
    }


@app.get("/api/ml/seed/result/{batch_id}")
async def get_batch_result(batch_id: str, seller_address: str = "0x0"):
    """Retrieve a recent report from the internal inference service."""
    data = _cached_reports.get((seller_address, batch_id))
    if data:
        return {"success": True, "data": data}

    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=f"No AI quality report found for batch '{batch_id}'."
    )


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
