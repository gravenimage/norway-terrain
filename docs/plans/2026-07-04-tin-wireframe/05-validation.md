# Package E — Validation & Sign-off

> Run after C (full or subset build) and D. Mostly manual/visual with a few
> scripted probes. Record results (numbers + screenshots) in a
> `docs/plans/2026-07-04-tin-wireframe/RESULTS.md` as you go.

## E1. Scripted probes (extend existing test files, `@pytest.mark.subset`)

1. **Road flatness (the headline requirement).** For 25 random Fv450 stations
   from `byrkjedal.bin`: load the containing z6 tile, take all vertices within
   `ROAD_HALF_W[cls]·1.1` of the station's centreline segment and belonging to
   road-material triangles; assert `max(z) − min(z) < 0.05` per station
   cross-section. Report the worst case.
2. **Water carve depth.** For 25 random stream-axis stations (recompute axes
   with `tin_geom` from `water_features.json`): nearest WATER_STREAM vertex z
   vs nearest bank_top vertex z → difference within [0.1, 1.0+0.05].
3. **Shoreline crispness.** For 10 lakes in the subset: every triangle with
   centroid inside the lake poly (eroded 0.5 m) has mat 7; every triangle
   with centroid outside (dilated 0.5 m) has mat ≠ 7/8/9.
4. **Border identity (same z).** For every adjacent z6 pair in the subset:
   the (x, y, z) sets of shared-edge base vertices are identical.
5. **Footprints.** 20 random road stations + 10 lake interior points →
   blocked by `footprints.bin`; 20 random points ≥ 100 m from all features →
   not blocked.

## E2. Visual checklist (subset, then full build)

In `tin.html`, wire mode unless stated:

- [ ] Sidehill Fv450 stretch: corridor triangles form a visibly level ribbon
      across the slope; bank bands step down/up to terrain; at exag 3.0 no
      terrain pokes through the corridor.
- [ ] A T-junction near Ålgård: no elevation step where the roads meet.
- [ ] Lake shoreline: single crisp polyline of constraint edges; fill mode
      shows a clean blue/terrain boundary; no sawtooth.
- [ ] A stream crossing open terrain: visible carved groove with two bank
      lines; fill mode shows WATER_BANK strips.
- [ ] Road crossing a stream (non-bridge): road wins, water bands stop at the
      corridor edge (culvert look). Bridge-tagged crossing: road NOT
      flattened there (known limitation, just confirm no artefact).
- [ ] Same-z tile borders invisible in wire mode (no doubled edges).
- [ ] Cross-z seams: orbit low over a seam in fill mode — skirts hide holes;
      wire mode shows no stray skirt lines.
- [ ] Exag 0.5 → 3.0 sweep: stable, no rebuild hitching.
- [ ] Level cap 4: roads still flat (simplified), streams absent by design.

## E3. Performance budget (full build, 1080p, mid desktop GPU)

| Metric | Budget | How |
| --- | --- | --- |
| fps orbiting Byrkjedal at default SSE | ≥ 45 | HUD |
| fps wide view (whole region) | ≥ 45 | HUD |
| tiles drawn typical | ≤ 64 | HUD |
| JS heap | < 250 MB | DevTools |
| z6 tile fetch+parse+expand | < 25 ms median | `performance.mark` around source pipeline, log to console with `?debug=1` |
| Full `tin/` on disk | record it | decide chunking/committing after |

If fps misses: first lever is default SSE, second is LRU size, third is
moving parse to a Worker (D4 note). Do not micro-optimize the shader first.

## E4. Known limitations to document (README section, this branch)

- Bridges don't flatten or cut; tunnels not special-cased (tunnel-tagged ways
  are treated as ordinary roads — if a tunnel visibly gouges a mountainside in
  the subset, add `tunnel` to the same tag-matching used for `bridge` in C0
  and exclude those ways from corridors entirely).
- River polygon surfaces use nearest-axis z — braided/wide rivers may show
  slight cross-channel tilt.
- Shore clamp skipped on tile-border vertices (≤ 0.1 m imperfection possible
  at borders).
- Cross-z constraint mismatches are hidden by skirts, not solved.
- z0–z2 have no features; far views show plain terrain wireframe.

## E5. Wrap-up tasks

- [ ] `RESULTS.md` with probe numbers + 4 screenshots (sidehill road,
      junction, lake, stream) under `docs/screenshots/tin-*.png`.
- [ ] README: short "TIN wireframe viewer (experimental)" section — how to
      build (`water_fetch.py`, `tin_build.py`), how to open (`tin.html`),
      limitations list.
- [ ] Decide artifact strategy: if full `tin/` ≤ ~400 MB total, chunk via
      `data_parts/` like the DEM; else document local-build-only. (Decision
      for the human reviewer — present numbers, don't decide unilaterally.)
- [ ] Final: `npm run test:client && npm run test:tin` green;
      `uv run --with pytest ... pytest -q` green including subset marks.
