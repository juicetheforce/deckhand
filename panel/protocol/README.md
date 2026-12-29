# Wayland protocols

The XML files are copied unchanged from upstream; the `.c` and `-client.h`
files are generated from them by `wayland-scanner` 1.26.0 (`make protocols`
in `panel/`), and committed so that building deckhand-panel needs nothing of
them: only libwayland-client, and the headers of the X11 libraries it loads
where there is no layer-shell (`x11.c`).

| File | From | sha256 |
| --- | --- | --- |
| `xdg-shell.xml` | wayland-protocols 1.45, `stable/xdg-shell/` | `9d9e27038ca722f159a361293f8c6cd270dab907ab52de5b8ecfbb8d6b9651c2` |
| `xdg-output-unstable-v1.xml` | wayland-protocols 1.45, `unstable/xdg-output/` | `363d547c3eefe8959160cac903ff90b311d4b183005557d73640d9df2cfd7f79` |
| `wlr-layer-shell-unstable-v1.xml` | wlr-protocols, `unstable/` (fetched 2026-10-16) | `87e0b9c837aecd6977f76f3c47d73088b7159871f5d979dc1840f6cadb5e2ed8` |
| `ext-idle-notify-v1.xml` | wayland-protocols 1.45, `staging/ext-idle-notify/` | `e56a9c22684e6b46655f7221b798328e304c1efc8f63f01241a1cf8c070f4c30` |
| `viewporter.xml` | wayland-protocols 1.45, `stable/viewporter/` | `dcb12279a03746301fe490aaed4b38a403485a925abfce2ccfceb644e104fe71` |
| `fractional-scale-v1.xml` | wayland-protocols 1.45, `staging/fractional-scale/` | `5941de5d28f427ecdadddc8623a6f6af0a30b0ab4726847236ba7a7652b81316` |
| `cursor-shape-v1.xml` | wayland-protocols 1.45, `staging/cursor-shape/` | `bb57d91e53a79dadab7c612dab87c233393cee73673feefa7442cfbfdd9aed2f` |
| `tablet-v2.xml` | wayland-protocols 1.45, `stable/tablet/`: only because `cursor-shape-v1` names one of its interfaces | `3ea2783210086dfddef3994fec974f46a00cf175c06efdd8ea47c3007f812a80` |

Each carries its own licence in its `<copyright>` block, repeated in the
generated files.
