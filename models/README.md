# Your models

Models you train with `trainer/` land here and are loaded by EV on demand:

- `xgb-recall.json`: Forgetting Radar model (`npm run train:xgb -- --evidence ev-evidence.json`)
- `ev-me.json` + `ev-me.bin`: your EV-Me language model (`npm run train:gpt`)

They are personal and git-ignored. Delete them at any time; EV falls back to its built-in models.
