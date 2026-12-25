---
title: Map
description: An interactive map with markers, popups, routes, and geographic data layers.
component: true
links:
  doc: https://www.mapcn.dev/docs/basic-map
  api: https://www.mapcn.dev/docs/api-reference
---

```tsx
import { Map, MapControls, MapMarker, MarkerContent, MarkerPopup } from '../ui/map'

export function Places() {
  return (
    <Map className="h-72" center={[-122.4193, 37.7793]} zoom={13}>
      <MapControls />
      <MapMarker longitude={-122.4193} latitude={37.7793}>
        <MarkerContent />
        <MarkerPopup closeButton>San Francisco City Hall</MarkerPopup>
      </MapMarker>
    </Map>
  )
}
```

## Installation

```sh
moi ui-components add map
```

## Usage

Coordinate pairs use longitude first, then latitude. Markers take the two coordinates as named props.

Moi uses OpenFreeMap for street tiles without an API key. Maps default to light even when the device is in dark mode. Use `<Map theme="dark">` to choose a dark map explicitly.

For a data-only map, use `<Map blank>` and add your own layers. To supply a basemap, pass `styles={{ light, dark }}`. These styles take precedence over `blank`.

## Composition

Use `MapMarker` for individual places that need a custom pin, label, or popup. When pins overlap at the zoom levels people use, pass those places to `MapClusterLayer` as a GeoJSON point collection. The layer groups nearby points and shows a count.

For clusters in an overview and custom pins up close, render the cluster layer while zoomed out. At your chosen zoom, switch to individual `MapMarker` pins using the same coordinates.

| To show                      | Use                                                                                                                                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zoom and navigation controls | Add `MapControls`. Enable optional buttons with `showCompass`, `showLocate`, or `showFullscreen`.                                                                                                               |
| Pins and labels              | Put `MarkerContent` inside each `MapMarker` for a custom pin. Add `MarkerLabel` for a name or `MarkerTooltip` for a description on hover.                                                                       |
| A popup                      | Nest `MarkerPopup` in a marker to open it on click. Use `MapPopup` at a selected coordinate and clear the selection in `onClose`.                                                                               |
| A route and its progress     | Pass coordinates to `MapRoute`, fetching directions in the parent if needed. Set `progress` from 0 to 1. Nest `RouteProgress` for the traveled segment or `RouteMarker at="progress"` for the current position. |
| Connections between places   | Use `MapArc` with a record for each origin and destination pair.                                                                                                                                                |
| Regions and boundaries       | Pass a GeoJSON object or URL to `MapGeoJSON`.                                                                                                                                                                   |
| Dotted regions               | Pass a GeoJSON feature collection of polygons to [`MapDots`](https://www.mapcn.dev/docs/dot-map). Set `spacing` in degrees and `size` as a fraction of that spacing.                                            |
| Clusters of nearby points    | Pass a GeoJSON point collection or its URL to `MapClusterLayer`. Clicking a cluster zooms in by default.                                                                                                        |
| Camera movement              | Control the camera with `viewport` and `onViewportChange`, or call `flyTo` through a `MapRef`.                                                                                                                  |
| Custom layers                | Call `useMap()` in a child of `Map`. Wait for `isLoaded` before adding layers, and remove them and their listeners on cleanup.                                                                                  |

## API reference

See the [MapCN component reference](https://www.mapcn.dev/docs/api-reference) for props and the [advanced examples](https://www.mapcn.dev/docs/advanced-usage) for working with MapLibre directly.
