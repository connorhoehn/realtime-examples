# Work graph artifact integration seam

The frozen source contracts exist at realtime-modules `c646565` and
ui-components `5d098e72`, but neither commit includes matching work-graph
exports in its committed `dist` barrels. The app manifest also still pins
older SHAs (`df2b0aff` and `3b0a7e57`).

For that reason this directory contains only structural type seams. The app
integration must pass the installed `useWorkGraph` hook to
`WorkGraphProvider` and the installed `WorkGraph` component to
`WorkGraphView`. There is no mock fallback. Once the coordinator builds,
commits, and installs the exact library artifacts, these seams can be replaced
with type imports from the packages without changing transport behavior.
