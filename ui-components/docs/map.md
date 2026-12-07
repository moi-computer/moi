# Map

Use a map for places, trips, regions, or groups of nearby points. The default street map loads from OpenFreeMap and follows the light or dark theme. The browser loads the matching MapLibre worker from UNPKG, including for blank maps. Both services work without an account or API key. Keep attribution visible.

From the workspace root, run `moi ui-components add map --install`. Import from the installed file and give the map a height. This example fits in either a widget or a view.

```tsx
import { Map, MapControls, MapMarker, MarkerContent, MarkerPopup } from '../ui/map'

export default function Places() {
  return (
    <div className="h-72">
      <Map center={[-122.4193, 37.7793]} zoom={13}>
        <MapControls />
        <MapMarker longitude={-122.4193} latitude={37.7793}>
          <MarkerContent />
          <MarkerPopup closeButton>San Francisco City Hall</MarkerPopup>
        </MapMarker>
      </Map>
    </div>
  )
}
```

Run `moi bundle` after adding the example. Coordinate pairs use longitude first, then latitude. Markers also accept separate named props.

## Compose a map

| To show                                         | Use                                                                                                                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pins with names or hover text                   | Render one `MapMarker` per place. Put `MarkerContent`, `MarkerLabel`, `MarkerTooltip`, or `MarkerPopup` inside it.                                                                      |
| A popup at a selected position                  | Give `MapPopup` the selected longitude and latitude and clear the selection in `onClose`.                                                                                               |
| Zoom, compass, fullscreen, or location controls | Add `MapControls`. The optional locate button asks the browser for location access when clicked.                                                                                        |
| A trip or saved track                           | Pass an array of known coordinate pairs to `MapRoute`. Nest `RouteProgress` and `RouteMarker at="progress"` to show how far along it you are. Supply the route geometry from your data. |
| Connections between places                      | Pass records with a unique `id` and `from` and `to` coordinate pairs to `MapArc`.                                                                                                       |
| Regions or boundaries                           | Give `MapGeoJSON` a GeoJSON object or URL. Use fill and line paint props to style areas and callbacks for interaction.                                                                  |
| Many nearby points                              | Give `MapClusterLayer` a GeoJSON point feature collection. Clicking a cluster zooms in by default.                                                                                      |
| Camera movement or custom layers                | A child can call `useMap()` and wait for `isLoaded`. A parent can use `MapRef` to call methods such as `flyTo` or `fitBounds`. Clean up listeners when unmounting.                      |

Use `blank` to draw your own layers on a transparent map without requesting street tiles. Pass `styles={{ light, dark }}` for custom MapLibre style URLs or objects. Explicit styles take precedence over `blank`. Style URLs and any outside location services have their own terms.

The [mapcn API reference](https://www.mapcn.dev/docs/api-reference) has more examples. Use Moi’s relative imports and local install command. The [upstream source revision](https://github.com/AnmolSaini16/mapcn/blob/fd8ce8f7581a80376d7a9426364edeed17c99f35/src/registry/map.tsx) is recorded in the installed component.
