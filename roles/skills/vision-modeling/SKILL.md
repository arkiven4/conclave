---
name: vision-modeling
description: Build and check image and video models.
---

# Vision modeling

1. View 20 images with labels drawn. Check format: size, channels (RGB or BGR), bit depth, EXIF rotation, box format (xywh, xyxy, normalized).
2. Split by source: patient, video, scene, camera.
3. Baseline: pretrained backbone, linear layer. Then fine-tune with a small learning rate.
4. Augment only in ways that happen in real life; move boxes and masks with the image; view the result.
5. Resize: keep aspect (pad) when shape matters; small objects need resolution or tiles.
6. Measure: classification macro F1; detection mAP with IoU range and per size; segmentation Dice or IoU per class plus a boundary measure; tracking HOTA or IDF1.
7. Medical or microscope images: normalization by device, no flips that change meaning, per-patient scores.
8. Shortcut check: cover the object, or look only at borders; saliency is a hint, not proof.
9. Show failures in a grid: worst ten with prediction and truth.

Video: sample frames at a fixed rate; report per clip, not per frame.
