# Lusus GPU consent

The user explicitly requires confirmation before starting Lusus or training it.

- Do not start/restart a local Lusus service, load model weights onto a local
  GPU, run real inference/evaluations, or start training without fresh, explicit
  user confirmation for that run. Earlier permission is superseded.
- Do not bypass interactive consent checks, feed their confirmation strings,
  or reuse a previous run's approval. Do not add auto-start tasks/services.
- CPU-only tests with fake models, static checks, packaging, hosting configuration
  and account checks are allowed. Never make a real model call as a smoke test
  without asking first.
- The ZeroGPU migration may be implemented and deployed in a disabled state.
  Keep hosted inference disabled until the user confirms activation/testing.
  Never fall back to the local GPU or paid hardware automatically.
- Weights, training examples, access codes, account tokens and transcripts belong
  in ignored local storage or private hosting secrets, never public Git history.
