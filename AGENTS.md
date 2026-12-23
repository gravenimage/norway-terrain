# Working in this repository

- Start with [README.md](README.md) for running the app and [the developer guide](docs/client-architecture.md) for code ownership and checks. Superseded plans and reviews live in Git history. Do not use them as current instructions.
- The primary app is `viewer.html` with `src/client/`. The experimental TIN and Nocturne viewers share some code but use different terrain formats. Check both consumers when changing shared code.
- Start with `npm run test:client` and small fixtures. Run checks sequentially. Browser tests and regional data probes can exhaust desktop resources.
- Keep generated caches local. Preserve the user's data and avoid rebuilding regional assets as a side effect of a code change.
- Update the existing guides when workflows or contracts change. Keep implementation details next to the code and tests.
