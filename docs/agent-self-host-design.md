# Self-hosted assistant model: design and feasibility

Status: design only. Nothing here is built or tested, because this PC has no OCI access and the Hugging Face token cannot create or write anything (see 1).

## 1. What the Hugging Face token can and cannot do
- It is fine-grained with only discussion and post scopes. It cannot create a Space, upload a model, or run training.
- Hugging Face free serverless inference asks for a card, and the token would need the Inference permission.
- What is free on Hugging Face: downloading open model weights (no token needed for most). That is the useful part.
- To use it for more, create a new token with Write access (or the Inference permission) and paste it in Admin > Assistant.

## 2. Is "model in an Oracle bucket plus vector DB" possible?
Partly. The roles need separating:
- Object Storage bucket: holds the model file (a GGUF, 4 to 5 GB). Storage only, it cannot run a model. Always Free gives 20 GB.
- Autonomous Database (free tier): already holds the vector search. It cannot run an LLM. Already done.
- The model must run on a compute machine. The free option is an Always Free Ampere A1 VM (up to 4 OCPU, 24 GB RAM, 200 GB disk). No GPU.

So the self-hosted design is: A1 VM runs llama.cpp server, pulls the GGUF from the bucket, and exposes an OpenAI-compatible endpoint. The Worker already supports that (provider `openai_compatible` in Admin > Assistant), so no app code change is needed.

## 3. Honest limits
- Speed: a 7 to 8 billion parameter model at 4-bit on 4 Ampere cores gives about 3 to 6 tokens per second. A 170 word answer takes roughly 40 to 70 seconds. A 3 to 4 billion model gives 8 to 15 tokens per second (15 to 25 seconds). One user at a time per model; concurrent users queue.
- Always Free A1 capacity is often "out of capacity" in busy regions. It can take repeated tries, and idle Always Free instances may be reclaimed. Needs an OCI account and region choice from you.
- Quality: small models follow the facts-only format less reliably than gpt-oss-20b. The number checker and plain-data fallback stay in place, so wrong figures are still blocked, but more answers will fall back.
- Cost: free, but no quota only means no per-answer fee. The real limit becomes the VM's speed. Heavy use later needs a paid GPU or a paid API, which is a small cost per answer.

## 4. Fine-tuning: not recommended now
- The value in Tereflow is current numbers, and a tuned model would go stale on them. Retrieval of the nightly facts stays correct.
- Tuning is useful only for style and format (short answer, three picks, risks, next step, cite facts). That is a few hundred examples, with LoRA on a 3 to 8B model.
- Training needs a GPU. Free routes: Kaggle or Colab free GPU sessions (you run a notebook I can write). A Hugging Face write token is needed only to upload the result.
- Plan: do it only after the live assistant has collected real questions (Admin > Assistant log), then build the training set from answers that passed the number check.

## 5. Recommended path
1. Now: keep Workers AI as the default (works, small cost later). Set caps in Admin.
2. Create an OCI account and an Always Free A1 VM (Ubuntu, 4 OCPU, 24 GB). Open one port behind an HTTPS reverse proxy with an API key.
3. Put the GGUF in a bucket (Qwen2.5 3B or 7B Instruct, Llama 3.2 3B, or Phi-3.5 mini; all open weights, check each licence). Pull it to the VM, run `llama-server` with `--api-key`.
4. In Admin > Assistant: provider OpenAI-compatible, base URL of the VM, model id, token = the VM API key. Click Test. Compare 15 questions against the current model.
5. If quality and speed are acceptable, switch. If not, stay on Workers AI or pay for a small hosted model.
6. Optional later: LoRA tune for format on Kaggle, upload the merged GGUF to the bucket.

## 6. What I need from Daniel
- OCI access (a tenancy and an API key or console steps), or him creating the VM and giving me the address and key.
- A Hugging Face token with Write or Inference permission, only if we want a Hugging Face Space or an upload.
