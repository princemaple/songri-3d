# songri-3d

Browser 3D model viewer (Angular, zoneless) built on the `online-3d-viewer` engine. Files are read locally; nothing is uploaded.

## Commands

- `bun run start` dev server, `bun run build`, `bun run lint`, `bun run fmt:check`
- `bun run deploy` builds and deploys the Cloudflare Worker to `3d.songri.com` (see `cloudflare.config.ts`; deploy builds, then runs `cf deploy ./dist/songri-3d/browser`)

## Notes

- `src/app/build-info.ts` is generated (gitignored) by `scripts/build-info.mjs`. If you call `ng serve` / `ng build` directly, run `bun run build-info` first.
- Don't add `three` as a separate dependency at another version; `online-3d-viewer` pins it.
- STEP/IGES/BREP/FCStd, IFC, 3dm and Draco decoders are fetched from jsDelivr at runtime by the engine.
- `createViewer` in `src/app/viewer/engine.ts` escapes import errors because the engine writes them with `innerHTML`. Keep it when upgrading the engine.
- `src/app/viewer/lighting.ts` overrides the engine's `ShadingModel` methods; recheck it when upgrading the engine. The environment map is CC BY 3.0, so keep the credit in the lighting panel.
- `#model=<url>[,<url>...]` loads remote files (the host must allow CORS).
