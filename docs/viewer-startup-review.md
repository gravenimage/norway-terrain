# Getting roads, houses and trees on screen sooner

Review of `viewer.html` at `4667ab0` on Windows. This covers the main terrain viewer opened by `serve.py`. The TIN viewers have separate startup paths.

**Start by reusing HTTP connections, preparing the tree worker early, and generating trees around the camera.** These changes address independent delays. Loading only the nearby tree cells made the biggest difference to the time spent waiting for scenery. Reusing connections helped everything, including the point at which the viewer could start loading houses.

## Implementation follow-up

The following review records the original investigation. The implementation
on `codex/viewer-startup` now supports moving cameras, versioned seed and
canopy packs, idle rendering, lazy geology and per-layer retries.

Three runs of the moving-camera implementation at the same fixed viewpoint
with the cache already built gave median times of 1.05 s for terrain, 1.24 s
for Drive, 2.22 s for roads with houses and 2.31 s for the first detailed
trees. The last nearby cell arrived at a median 2.78 s. All runs submitted
92,688 tree instances from four cells and retained 4,675,584 bytes of tree
instance attributes. These measurements precede the subsequent changes to
stop idle rendering, defer distant buildings and serialize index preparation.
The full browser suite was interrupted by a machine hang. The later checks
used small fixtures without a GPU. The final revision needs fresh timing
measurements before making comparisons on other machines.

## What the camera saw

Seconds from navigation, near the Ålgård end of Fv450. Smaller is better. The last row gives medians for three fresh browser runs. Each column is timed independently.

| Configuration | Terrain | Houses | Terrain with roads and houses | Drive ready | Canopy | Detailed trees |
|---|---:|---:|---:|---:|---:|---:|
| Current viewer on localhost, worker timed out | 5.84 | 5.52 | 5.84 | 6.32 | 7.10 | 40.26 |
| Current viewer on 127.0.0.1, worker succeeded | 2.07 | 1.23 | 2.07 | 2.28 | 3.39 | 25.42 |
| Nearby trees, longer worker deadline, localhost HTTP/1.0 | 5.21 | 4.58 | 5.21 | 5.68 | 6.38 | 13.89 |
| Same experiment with HTTP/1.1 | 1.90 | 1.55 | 2.47 | 2.54 | 3.48 | 4.84 |
| Combined prototype on localhost, HTTP/1.1 | 1.01 | 1.88 | 2.12 | 1.91 | 3.45 | 3.88 |

The combined runs reached terrain with roads and houses in **1.91–2.43 s**, and detailed trees in **3.50–4.44 s**. All four nearby tree cells arrived by **3.52–4.47 s**. The prototype used a fixed location and omitted optional loads. It demonstrates feasibility for this view. It cannot follow a moving camera yet.

### Why a visibly empty forest can persist for half a minute

1. [Startup](../src/client/init.js#L289) waits for canopy download, parse and mesh construction before requesting tree seeds. The comment assumes an 8 MB canopy. The current file is **113.2 MB** and the seeds add **98.9 MB**. The canopy fades out near the camera, so a loaded canopy still leaves a gap while detailed trees are missing.
2. [The worker](../src/client/features/forest.js#L36) starts only after those downloads and the obstacle data are ready. On localhost it missed a three-second deadline. The [fallback](../src/client/features/forest.js#L270) ran a synchronous loop over the entire region. Chromium recorded **one 29.12 s main-thread task**. The logged mesh-building time was just 58 ms because that counter excludes the expansion loop. The UI could not paint partial results during that task.
3. Even with a healthy worker, [generation](../src/client/features/forest-generate.js) follows the order in which [the parser](../src/client/features/forest-parse.js) first encounters each 4 km cell. In three full worker runs the first nearby result was **cell 888 of 1,615**. The worker produced its first result within 0.54 s of launch, but the first local tree draw took 25.0–35.0 s from navigation. The precise wait depends on location. Two runs overlapped for part of generation, so use the independent 25.0 s run as the cleaner comparison.
4. The generator expands 4,120,464 seeds into 65,927,424 candidate trees. It rejected 443,757 against roads and buildings. The five attribute arrays reserve 48 bytes per candidate, including unused slots, or **3.16 GB** before other scene data. Transfers avoid copying those arrays, but the meshes retain them. [Culling](../src/client/features/forest.js#L385) happens after generation. Four cells containing 92,688 instances passed the test here. The seven-cell experiment reserved 8.55 MB and produced the same visible cell and instance counts. These are CPU attribute sizes, not measured GPU memory.

**Implementation order**

- Start the worker while downloading other resources. Distinguish a slow module load from an actual worker error. Retry transient failures, then fall back to a small, interruptible local job or keep the canopy visible. Never expand the whole region synchronously. A longer timeout alone left the test waiting 6.89 s from worker launch to first result.
- For a small first change, sort cells by distance to the restored camera, using bounds rather than just the centre. Preserve the original global seed index used by the jitter hash. Sorting alone would still allocate the full 3.16 GB.
- For the durable solution, keep the parsed seed index and obstacle data in a resident worker. Send requests for cells intersecting the live fade range plus a margin. Check the queue between cells, drop stale requests, prefetch along the driving direction, and evict distant geometry under a byte budget. Dispose GPU resources and release CPU references. A teleport should replace the queue immediately. Preserve the canopy until local detail is ready, then crossfade per cell.
- If seed download still dominates, package spatially indexed seed blocks at build time. Keep stable IDs and boundary padding for jitter and obstacle checks. Separate files work with the current static server. A single archive needs verified byte-range support. Avoid making the full regional download a prerequisite for a local view.

## Why houses and roads arrive late

**Connection setup costs several seconds on this machine.** [serve.py](../serve.py#L70) uses a threaded server with Python's default HTTP/1.0 handler. The viewer fetches about 56 client modules and this camera requested 129 terrain PNGs. The scene initialized at 3.89 s on localhost and 0.53 s on the IPv4 address in the original runs. In a separate test of six simultaneous uncached metadata requests per batch, 18 batches per condition, localhost took 315–340 ms per batch on HTTP/1.0 and 8–30 ms on HTTP/1.1 after initial navigation. IPv4 took 13–19 ms on HTTP/1.0. This isolates the connection penalty without establishing its OS-level cause.

Use a `SimpleHTTPRequestHandler` subclass with `protocol_version = "HTTP/1.1"`, retain threading, and check content lengths, conditional requests, idle connection cleanup and shutdown. Keep the localhost URL so camera and route preferences stay under the same origin. The IPv4 address is useful for diagnosis but has separate browser storage. Consider serving the pinned Three.js dependencies locally for offline reliability. The CDN was responsive in these tests.

**The viewer competes with its own optional data.** The default E39 startup requests **333.1 MB of binary files**, before terrain, scripts and JSON. The two geology rasters alone total 62.4 MB. [Startup](../src/client/init.js#L388) loads both and the faults even with geology closed. Defer them until requested. Preserve the existing two-layer identify result when either overlay is active. Show pending and failure states, and respect toggles made before loading finishes.

Give the first coarse terrain coverage, roads, buildings, route manifest and selected route priority. [Terrain traversal](../src/client/terrain/terrain-lod.js#L90) requests a fine tile and its ancestors on a miss, with no global concurrency limit. Start with coarse coverage and admit refinements through a bounded queue. Reprioritize after camera movement. Bring in nearby canopy, trees and water as capacity opens, then amenities. Use readiness events and measured budgets in production. A timer is brittle. Parallelizing every download can delay houses, and the experiments did not show a consistent house improvement from staging alone.

**There is substantial work after download.** In the original localhost run, the road data was available at 4.79 s and the HUD reported roads at 5.24 s. Buildings took 213 ms from available buffer to HUD. Both intervals coincided with long tasks. The combined prototype still had 0.30–0.54 s stalls.

- [Roads](../src/client/overlays/roads.js#L143) allocate 3.9 million separate cell arrays for 581,332 references, then flatten the grid again for placement. Count references into typed arrays, compute prefix offsets, and fill one flat list. Share those offsets with the obstacle service. Preserve class order and the shader limit without truncating CPU collision queries. Move CPU preparation off the UI thread.
- [Buildings](../src/client/features/buildings.js#L106) parse all 414,216 records, build a [second grid](../src/client/services/placement-obstacles.js#L68), and construct all 447 cells without yielding. Publish footprints independently of rendering, then build visible cells first in small batches. Keep full obstacle coverage for nearby tree placement. Use the existing budget helper or prepare attributes in a worker.
- [Canopy](../src/client/features/canopy.js) and [water](../src/client/features/water.js) copy every vertex and index array with `.slice()`. Read-only views reduced canopy parsing from about 70 ms to 1–4 ms in the experiments. Views retain the parent buffer, so reconsider this once individual cells can be evicted. Water currently submits all 2,012 meshes. With conservative water bounds the combined test submitted 1,235 scene draws instead of 2,208. Recompute bounds on exaggeration changes before shipping.

## Slow, failed, or out of range?

These need distinct feedback. The original Chrome tab logged failed fetches for roads, buildings, the route manifest and other layers. Reloading recovered them. The tests do not prove why those requests failed. A [route load error](../src/client/features/roadtrip.js#L284) leaves [the panel](../src/client/ui/roadtrip-panel.js#L123) saying “loading…” indefinitely. A missing obstacle layer lets tree generation proceed with incomplete placement data.

Check HTTP status, bound transient retries with backoff, show a retry action per failed layer, and invalidate affected tree cells after obstacle recovery. Populate route choices when the manifest arrives. Keep Drive disabled until the chosen binary is ready. Show progress for the current view separately from background work.

The [initial camera](../src/client/rendering/scene.js#L34) starts at 90 km altitude unless a saved position exists. The default ranges are 22 km for houses, 30 km for canopy and 1.8 km for detailed trees. The overview should skip out-of-range work and explain when to zoom in. A saved close-up should prioritize its immediate surroundings.

## Test method and acceptance checks

Playwright Chromium, GTX 960 via ANGLE D3D11, 960 × 600, fresh browser contexts, no simulated throttling. Camera position `[-51400, -20750, 700]`, target `[-50900, -19700, 200]`, set through the existing camera preference before navigation. OS file caches were not flushed. Timings use the browser clock, resource entries, long tasks, worker messages, enabled route controls and the first completed renderer call with eligible meshes or the ready road uniform. These are draw submissions, not pixel-readback or input-latency measurements.

Temporary servers used the same local assets. The nearby experiment expanded only 4 km cells whose centres fell within 6 km horizontally, retained all seed downloads and obstacle checks, and allowed 15 s for worker startup. Three IPv4 runs with just those changes reached trees in 4.36–4.83 s. The combined localhost prototype also reused connections, limited early refinement to level 2 for 1.15 s, deferred forest, water and amenities until roads and houses finished, fetched both forest files together, omitted geology and faults, used typed-array views and culled water at default exaggeration. No production code changed.

For regression testing, extend [the current readiness check](../tests-js/helpers/viewer-page.mjs) beyond cache count and FPS. Record first coarse coverage, first populated frame, first and last requested nearby tree cells, Drive ready, longest task, input delay and retained bytes. Compare repeated cold and warm runs at overview, Ålgård, a dense town and a remote forest. Test camera restores, fast pans, route changes, teleports, geology toggles, delayed workers and failed requests. Check for missing cells, pop-in, trees on roads or roofs, and memory growth after a round trip.

Suggested first targets on this machine are a median populated frame under 2.5 s, nearby detail under 5 s and no synchronous regional fallback. Then address remaining main-thread tasks over 100 ms. Validate at native display resolution before treating these as general performance targets.
