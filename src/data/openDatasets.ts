export interface OpenDatasetSource {
  id: string;
  provider: 'huggingface' | 'github_plantdoc';
  datasetRef: string; // e.g. 'Project-AgML/Dhan-Shomadhan_rice_leaf_disease_classification'
  split?: string;
  title: string;
  shortLabel?: string;
  region: string;
  url: string;
  plantDocFolders?: Array<{ folder: string; diseaseId: string }>;
}

export const OPEN_CROP_DATASETS: Record<string, OpenDatasetSource[]> = {
  rice: [
    {
      id: 'agml_dhan_shomadhan',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/Dhan-Shomadhan_rice_leaf_disease_classification',
      split: 'train',
      title: 'Dhan-Shomadhan Bangladesh Rice Leaf Disease Dataset',
      shortLabel: 'Dhan-Shomadhan',
      region: 'Bangladesh',
      url: 'https://huggingface.co/datasets/Project-AgML/Dhan-Shomadhan_rice_leaf_disease_classification',
    },
    {
      id: 'agml_rice_bd',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/rice_disease_classification_bangladesh',
      split: 'train',
      title: 'Rice Leaf Disease Classification Bangladesh',
      shortLabel: 'BD Rice',
      region: 'Bangladesh',
      url: 'https://huggingface.co/datasets/Project-AgML/rice_disease_classification_bangladesh',
    },
  ],
  tomato: [
    {
      id: 'agml_tomato',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/tomato_disease_detection',
      split: 'train',
      title: 'AgML Tomato Disease Detection Dataset',
      region: 'Global / Field & Lab',
      url: 'https://huggingface.co/datasets/Project-AgML/tomato_disease_detection',
    },
    {
      id: 'plantdoc_tomato',
      provider: 'github_plantdoc',
      datasetRef: 'pratikkayal/PlantDoc-Dataset',
      title: 'PlantDoc Wild Tomato Leaf Dataset',
      region: 'In-the-Wild Field',
      url: 'https://github.com/pratikkayal/PlantDoc-Dataset',
      plantDocFolders: [
        { folder: 'Tomato leaf', diseaseId: 'healthy' },
        { folder: 'Tomato Early blight leaf', diseaseId: 'early_blight' },
        { folder: 'Tomato leaf late blight', diseaseId: 'late_blight' },
        { folder: 'Tomato Septoria leaf spot', diseaseId: 'septoria_leaf_spot' },
        { folder: 'Tomato leaf yellow virus', diseaseId: 'yellow_leaf_curl_virus' },
        { folder: 'Tomato mold leaf', diseaseId: 'leaf_mold' },
        { folder: 'Tomato leaf bacterial spot', diseaseId: 'bacterial_spot' },
        { folder: 'Tomato leaf mosaic virus', diseaseId: 'mosaic_virus' },
        { folder: 'Tomato two spotted spider mites leaf', diseaseId: 'spider_mites' },
      ],
    },
  ],
  potato: [
    {
      id: 'agml_potato',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/potato_leaf_disease_classification',
      split: 'train',
      title: 'AgML Potato Leaf Disease Classification',
      region: 'South Asia / Global',
      url: 'https://huggingface.co/datasets/Project-AgML/potato_leaf_disease_classification',
    },
    {
      id: 'plantdoc_potato',
      provider: 'github_plantdoc',
      datasetRef: 'pratikkayal/PlantDoc-Dataset',
      title: 'PlantDoc Wild Potato Leaf Dataset',
      region: 'In-the-Wild Field',
      url: 'https://github.com/pratikkayal/PlantDoc-Dataset',
      plantDocFolders: [
        { folder: 'Potato leaf early blight', diseaseId: 'early_blight' },
        { folder: 'Potato leaf late blight', diseaseId: 'late_blight' },
      ],
    },
  ],
  banana: [
    {
      id: 'agml_banana',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/banana_leaf_disease_classification',
      split: 'train',
      title: 'AgML Banana Leaf Disease Classification',
      region: 'South Asia',
      url: 'https://huggingface.co/datasets/Project-AgML/banana_leaf_disease_classification',
    },
  ],
  bean: [
    {
      id: 'agml_bean',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/bean_cowpea_leaf_disease_classification',
      split: 'train',
      title: 'Bean & Cowpea Leaf Disease Classification',
      region: 'Tropical / Field',
      url: 'https://huggingface.co/datasets/Project-AgML/bean_cowpea_leaf_disease_classification',
    },
  ],
  black_gram: [
    {
      id: 'agml_black_gram',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/blackgram_plant_leaf_disease_classification',
      split: 'train',
      title: 'Black Gram Plant Leaf Disease Dataset',
      region: 'India / Bangladesh',
      url: 'https://huggingface.co/datasets/Project-AgML/blackgram_plant_leaf_disease_classification',
    },
  ],
  cauliflower: [
    {
      id: 'agml_cauliflower',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/cauliflower_leaf_disease_classification',
      split: 'train',
      title: 'Cauliflower Leaf Disease Dataset',
      region: 'Bangladesh',
      url: 'https://huggingface.co/datasets/Project-AgML/cauliflower_leaf_disease_classification',
    },
  ],
  chili: [
    {
      id: 'agml_chili',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/COLD_chili_leaf_disease_classification',
      split: 'train',
      title: 'Chili Leaf Disease Classification (COLD)',
      region: 'South Asia',
      url: 'https://huggingface.co/datasets/Project-AgML/COLD_chili_leaf_disease_classification',
    },
    {
      id: 'plantdoc_chili',
      provider: 'github_plantdoc',
      datasetRef: 'pratikkayal/PlantDoc-Dataset',
      title: 'PlantDoc Pepper / Chili Leaf Dataset',
      region: 'In-the-Wild Field',
      url: 'https://github.com/pratikkayal/PlantDoc-Dataset',
      plantDocFolders: [
        { folder: 'Bell_pepper leaf', diseaseId: 'healthy' },
        { folder: 'Bell_pepper leaf spot', diseaseId: 'bacterial_leaf_spot' },
      ],
    },
  ],
  cotton: [
    {
      id: 'agml_cotton_bd',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/cotton_leaf_disease_classification_bangladesh_2',
      split: 'train',
      title: 'Cotton Leaf Disease Dataset (Bangladesh)',
      region: 'Bangladesh',
      url: 'https://huggingface.co/datasets/Project-AgML/cotton_leaf_disease_classification_bangladesh_2',
    },
  ],
  eggplant: [
    {
      id: 'agml_eggplant',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/eggplant_leaf_disease_classification',
      split: 'train',
      title: 'Eggplant / Brinjal Leaf Disease Dataset',
      region: 'Bangladesh',
      url: 'https://huggingface.co/datasets/Project-AgML/eggplant_leaf_disease_classification',
    },
  ],
  groundnut: [
    {
      id: 'agml_groundnut',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/groundnut_leaf_disease_classification',
      split: 'train',
      title: 'Groundnut Leaf Disease Dataset',
      region: 'South Asia',
      url: 'https://huggingface.co/datasets/Project-AgML/groundnut_leaf_disease_classification',
    },
  ],
  guava: [
    {
      id: 'agml_guava',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/guava_disease_classification',
      split: 'train',
      title: 'Guava Disease Classification Dataset',
      region: 'Bangladesh / South Asia',
      url: 'https://huggingface.co/datasets/Project-AgML/guava_disease_classification',
    },
  ],
  jute: [
    {
      id: 'agml_jute',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/jute_disease_classification',
      split: 'train',
      title: 'Jute Disease Classification Dataset',
      region: 'Bangladesh',
      url: 'https://huggingface.co/datasets/Project-AgML/jute_disease_classification',
    },
  ],
  lemon: [
    {
      id: 'agml_lemon',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/lemon_leaf_disease_classification',
      split: 'train',
      title: 'Lemon Leaf Disease Classification',
      region: 'South Asia',
      url: 'https://huggingface.co/datasets/Project-AgML/lemon_leaf_disease_classification',
    },
  ],
  maize: [
    {
      id: 'plantdoc_maize',
      provider: 'github_plantdoc',
      datasetRef: 'pratikkayal/PlantDoc-Dataset',
      title: 'PlantDoc Wild Maize / Corn Leaf Dataset',
      region: 'In-the-Wild Field',
      url: 'https://github.com/pratikkayal/PlantDoc-Dataset',
      plantDocFolders: [
        { folder: 'Corn leaf blight', diseaseId: 'northern_leaf_blight' },
        { folder: 'Corn rust leaf', diseaseId: 'common_rust' },
        { folder: 'Corn Gray leaf spot', diseaseId: 'gray_leaf_spot' },
      ],
    },
  ],
  malabar_spinach: [
    {
      id: 'agml_malabar',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/malabar_spinach_disease_classification',
      split: 'train',
      title: 'Malabar Spinach (Pui Shak) Disease Dataset',
      region: 'Bangladesh',
      url: 'https://huggingface.co/datasets/Project-AgML/malabar_spinach_disease_classification',
    },
  ],
  mango: [
    {
      id: 'agml_mango_bd',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/MangoImageBD_classification',
      split: 'train',
      title: 'MangoImageBD Classification Dataset',
      region: 'Bangladesh',
      url: 'https://huggingface.co/datasets/Project-AgML/MangoImageBD_classification',
    },
  ],
  moringa: [
    {
      id: 'agml_moringa',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/MoringaLeafNet_disease_classification',
      split: 'train',
      title: 'MoringaLeafNet Disease Classification',
      region: 'Bangladesh / South Asia',
      url: 'https://huggingface.co/datasets/Project-AgML/MoringaLeafNet_disease_classification',
    },
  ],
  papaya: [
    {
      id: 'agml_papaya_bd',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/papaya_leaf_disease_classification_bangladesh',
      split: 'train',
      title: 'Papaya Leaf Disease Dataset (Bangladesh)',
      region: 'Bangladesh',
      url: 'https://huggingface.co/datasets/Project-AgML/papaya_leaf_disease_classification_bangladesh',
    },
  ],
  radish: [
    {
      id: 'agml_radish',
      provider: 'huggingface',
      datasetRef: 'Project-AgML/radish_leaf_disease_classification',
      split: 'train',
      title: 'Radish Leaf Disease Classification',
      region: 'Bangladesh / South Asia',
      url: 'https://huggingface.co/datasets/Project-AgML/radish_leaf_disease_classification',
    },
  ],
};

export function getOpenDatasetsForCrop(cropId: string): OpenDatasetSource[] {
  return OPEN_CROP_DATASETS[cropId] ?? [];
}

export function buildTrainingScriptPy(): string {
  return `#!/usr/bin/env python3
"""
LeafGrid Hybrid Training Pipeline (95-99% Target Field Accuracy)
Merges verified open-source Hugging Face datasets (Project-AgML Bangladesh crops + PlantVillage)
with your locally collected LeafGrid field dataset ZIP folders and fine-tunes ConvNeXt-Small.

Requirements (run in Google Colab / Kaggle GPU):
  pip install -q timm datasets torchvision pillow scikit-learn onnx
"""

import os
from pathlib import Path
from PIL import Image
import torch
import torch.nn as nn
from torch.utils.data import Dataset, DataLoader, ConcatDataset
import torchvision.transforms as T
import timm
from datasets import load_dataset

# Verified open-source research datasets mapped to LeafGrid crops
HF_OPEN_DATASETS = [
    ("rice", "Project-AgML/Dhan-Shomadhan_rice_leaf_disease_classification"),
    ("rice", "Project-AgML/rice_disease_classification_bangladesh"),
    ("jute", "Project-AgML/jute_disease_classification"),
    ("papaya", "Project-AgML/papaya_leaf_disease_classification_bangladesh"),
    ("eggplant", "Project-AgML/eggplant_leaf_disease_classification"),
    ("cauliflower", "Project-AgML/cauliflower_leaf_disease_classification"),
    ("cotton", "Project-AgML/cotton_leaf_disease_classification_bangladesh_2"),
    ("malabar_spinach", "Project-AgML/malabar_spinach_disease_classification"),
    ("moringa", "Project-AgML/MoringaLeafNet_disease_classification"),
    ("radish", "Project-AgML/radish_leaf_disease_classification"),
    ("potato", "Project-AgML/potato_leaf_disease_classification"),
    ("tomato", "Project-AgML/tomato_disease_detection"),
    ("banana", "Project-AgML/banana_leaf_disease_classification"),
    ("chili", "Project-AgML/COLD_chili_leaf_disease_classification"),
    ("black_gram", "Project-AgML/blackgram_plant_leaf_disease_classification"),
    ("groundnut", "Project-AgML/groundnut_leaf_disease_classification"),
    ("guava", "Project-AgML/guava_disease_classification"),
    ("lemon", "Project-AgML/lemon_leaf_disease_classification"),
    ("bean", "Project-AgML/bean_cowpea_leaf_disease_classification"),
]

LEAFGRID_ZIP_DIR = Path("./leafgrid_dataset")  # Unzip your LeafGrid export here
MODEL_NAME = "convnext_small.fb_in22k_ft_in1k_384"
IMAGE_SIZE = 384
EPOCHS = 15
BATCH_SIZE = 16


def normalize_label(crop_id: str, raw_label: str) -> str:
    clean = raw_label.strip().lower().replace(" ", "_").replace("-", "_")
    if "fresh" in clean or "healthy" in clean:
        return f"{crop_id}__healthy"
    return f"{crop_id}__{clean}"


def collect_local_leafgrid_records():
    records = []
    if not LEAFGRID_ZIP_DIR.exists():
        return records
    for crop_dir in LEAFGRID_ZIP_DIR.iterdir():
        if not crop_dir.is_dir():
            continue
        for disease_dir in crop_dir.iterdir():
            if not disease_dir.is_dir():
                continue
            label = f"{crop_dir.name}__{disease_dir.name}"
            for img_path in disease_dir.glob("*.jpg"):
                records.append(("local", img_path, label))
    return records


class UnifiedLeafDataset(Dataset):
    def __init__(self, samples, label_to_idx, transform):
        self.samples = samples
        self.label_to_idx = label_to_idx
        self.transform = transform

    def __len__(self):
        return len(self.samples)

    def __getitem__(self, idx):
        kind, payload, label_name = self.samples[idx]
        img = Image.open(payload).convert("RGB") if kind == "local" else payload.convert("RGB")
        return self.transform(img), self.label_to_idx[label_name]


def main():
    device = "cuda" if torch.cuda.is_available() else "cpu"
    samples = collect_local_leafgrid_records()
    print(f"Loaded {len(samples)} local LeafGrid field photos.")

    for crop_id, hf_id in HF_OPEN_DATASETS:
        try:
            ds = load_dataset(hf_id, split="train")
            label_feat = ds.features.get("label")
            names = getattr(label_feat, "names", None)
            for row in ds:
                raw_lbl = names[row["label"]] if names else str(row["label"])
                samples.append(("hf", row["image"], normalize_label(crop_id, raw_lbl)))
            print(f"Merged {len(ds)} images from {hf_id}")
        except Exception as exc:
            print(f"Skipped {hf_id}: {exc}")

    labels = sorted({lbl for _, _, lbl in samples})
    label_to_idx = {lbl: i for i, lbl in enumerate(labels)}
    print(f"Total unified images: {len(samples)} across {len(labels)} classes.")

    train_tf = T.Compose([
        T.RandomResizedCrop(IMAGE_SIZE, scale=(0.75, 1.0)),
        T.RandomHorizontalFlip(),
        T.RandomVerticalFlip(),
        T.ColorJitter(brightness=0.2, contrast=0.2, saturation=0.2),
        T.ToTensor(),
        T.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])

    dataset = UnifiedLeafDataset(samples, label_to_idx, train_tf)
    loader = DataLoader(dataset, batch_size=BATCH_SIZE, shuffle=True, num_workers=2)

    model = timm.create_model(MODEL_NAME, pretrained=True, num_classes=len(labels)).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=2e-4, weight_decay=1e-2)
    criterion = nn.CrossEntropyLoss(label_smoothing=0.05)

    for epoch in range(1, EPOCHS + 1):
        model.train()
        correct, total = 0, 0
        for imgs, targets in loader:
            imgs, targets = imgs.to(device), targets.to(device)
            optimizer.zero_grad()
            logits = model(imgs)
            loss = criterion(logits, targets)
            loss.backward()
            optimizer.step()
            correct += (logits.argmax(dim=1) == targets).sum().item()
            total += targets.size(0)
        print(f"Epoch {epoch}/{EPOCHS} — Train Acc: {100.0 * correct / max(1, total):.2f}%")

    torch.save({"model": model.state_dict(), "classes": labels}, "leafgrid_convnext_best.pt")
    print("Saved fine-tuned weights to leafgrid_convnext_best.pt")


if __name__ == "__main__":
    main()
`;
}
