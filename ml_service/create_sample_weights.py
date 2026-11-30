"""
Utility script to generate and save an initialized ViT-B/16 checkpoint
matching the exact head architecture for development and testing.
Saves to ml_service/models/sample_vit.pth.
"""

import torch
from model import get_classifier, DEFAULT_WEIGHTS_PATH

def main():
    sample_path = DEFAULT_WEIGHTS_PATH.with_name("sample_vit.pth")
    sample_path.parent.mkdir(parents=True, exist_ok=True)
    if sample_path.exists():
        raise FileExistsError(sample_path)

    print(f"Initializing ViT-B/16 architecture for SeedSure...")
    classifier = get_classifier(weights_path=str(sample_path))
    
    # Save the initialized model state dict so live inference can be tested
    with sample_path.open("xb") as sample:
        torch.save(classifier.model.state_dict(), sample)
    print(f"[SUCCESS] Exported initialized checkpoint to: {sample_path}")
    print("Use MODEL_WEIGHTS_PATH to select this sample for local smoke tests.")
    print("NOTE: For IEEE research demonstration, use the trained 'best_vit.pth' from Google Colab.")

if __name__ == "__main__":
    main()
