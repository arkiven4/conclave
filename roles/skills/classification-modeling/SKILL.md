---
name: classification-modeling
description: Build and check a classifier or detector, from simple to complex.
---

# Classification and detection

1. Baselines: majority class; logistic regression or gradient boosting on simple features; a frozen pretrained encoder with a linear layer.
2. Split by group (speaker, patient, source). Small data: grouped cross-validation, nested if you tune.
3. Imbalance: class weights or sampling on TRAIN only. Report macro F1 or balanced accuracy, and average precision for rare events.
4. Fine-tune the encoder only when the linear layer is clearly beaten by a bigger head; lower learning rate for the encoder.
5. Regularize before growing: augmentation that keeps the label true, weight decay, early stopping on validation.
6. Threshold: choose on validation for the real cost of errors; then freeze it.
7. Calibration: reliability plot, expected calibration error; temperature scaling on validation.
8. Errors: confusion matrix, worst ten items, results per group. Detection: say the matching rule (IoU, time collar).
9. Report mean and spread over seeds or folds.

Stop when two honest attempts bring no gain over the simple baseline, and say so.
