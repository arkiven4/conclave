---
name: inference-deploy
description: Export, serve and check a trained model.
---

# Inference and deployment

1. Freeze: checkpoint hash, code commit, preprocessing settings, label list.
2. Reference set: 20 to 100 inputs with the original outputs saved. Include short, long, silent, odd.
3. Load safely: safetensors or `weights_only=True`. Never unpickle files from strangers.
4. Export (ONNX, TorchScript, GGUF, or none). Test dynamic lengths. Compare with the reference: maximum difference, and the task metric.
5. Quantize only after parity; measure the metric again, per group.
6. Speed on the target machine: warm up, then median and 95th percentile, memory, batch 1 and the real batch. Audio: real-time factor.
7. Service: input limits (size, length, type), timeout, queue limit, health route, clear errors. Do not log user audio or text.
8. Tools: llama.cpp for CPU or small GPU, vLLM for many users on a big GPU, ONNX Runtime for small models, FastAPI around it.
9. Package in a container; note how to go back to the previous model.

Adapted ideas: Orchestra Research llama-cpp and vllm skills (MIT).
