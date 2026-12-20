[Liquid Glass UI](https://github.com/bilalgursen/liquid-glass/tree/7780238992b64e7938f45a8273a42c84c7e68f1c/src/components/liquid-glass) — MIT, see LICENSE.

Only the shared renderer, DOM snapshot, GlassLens and GlassLayer are needed.
ReNote owns the interactive controls and loads the decorative canvases on demand.

Local changes: sync layer refs after React commits, and avoid reassigning the
position tokens in dom-snapshot. No changes to shaders or rendering parameters.
The two dotAll patterns in dom-snapshot use equivalent ES2017 character classes.
