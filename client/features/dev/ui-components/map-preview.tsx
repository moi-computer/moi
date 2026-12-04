import { useEffect, useState } from 'react'

import { Button } from '@/ui-components/button'
import {
  Map,
  MapArc,
  MapClusterLayer,
  MapControls,
  MapGeoJSON,
  MapMarker,
  MapRoute,
  MarkerContent,
  MarkerLabel,
  MarkerPopup,
  RouteMarker,
  RouteProgress,
  useMap
} from '@/ui-components/map'

const examples = ['Places', 'Route', 'Arcs', 'Areas', 'Clusters'] as const
type Example = (typeof examples)[number]
type Coordinate = [number, number]
const center: Coordinate = [-122.42, 37.776]
const places: { name: string; point: Coordinate }[] = [
  { name: 'City Hall', point: [-122.4193, 37.7793] },
  { name: 'Public Library', point: [-122.4163, 37.7786] },
  { name: 'Patricia’s Green', point: [-122.4245, 37.7764] }
]
const path = places.map(place => place.point)
const arcs = [
  { id: 'west', from: path[0], to: path[2] },
  { id: 'east', from: path[2], to: path[1] }
]
const area: GeoJSON.Polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [-122.4248, 37.7751],
      [-122.4224, 37.7754],
      [-122.4227, 37.7774],
      [-122.4251, 37.7771],
      [-122.4248, 37.7751]
    ]
  ]
}
const points: GeoJSON.FeatureCollection<GeoJSON.Point> = {
  type: 'FeatureCollection',
  features: [-2, -1, 0, 1, 2].map(offset => ({
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'Point',
      coordinates: [center[0] + offset * 0.00055, center[1]]
    }
  }))
}

// Wait for the first painted frame with data, including the worker-backed layers.
function MapCamera() {
  const { map, isLoaded } = useMap()
  const [zoom, setZoom] = useState<number>()
  useEffect(() => {
    if (!map || !isLoaded) return
    const update = () => setZoom(map.getZoom())
    map.on('idle', update)
    map.triggerRepaint()
    return () => {
      map.off('idle', update)
    }
  }, [map, isLoaded])
  return (
    <div className="absolute bottom-2 left-2 flex items-center gap-2 rounded-md bg-background p-1 shadow-sm">
      <Button
        size="xs"
        variant="ghost"
        disabled={zoom === undefined}
        onClick={() => map?.flyTo({ center, zoom: 13 })}
      >
        Reset view
      </Button>
      {zoom !== undefined && (
        <output aria-label="Map zoom" className="pr-1 text-xs tabular-nums">
          {zoom.toFixed(1)}
        </output>
      )}
    </div>
  )
}

export function MapPreview() {
  const [example, setExample] = useState<Example>('Places')
  const [progress, setProgress] = useState(0.5)
  return (
    <div className="flex w-full max-w-2xl flex-col gap-3">
      <div aria-label="Map examples" role="group" className="flex flex-wrap gap-1">
        {examples.map(name => (
          <Button
            key={name}
            size="sm"
            aria-pressed={example === name}
            variant={example === name ? 'secondary' : 'ghost'}
            onClick={() => setExample(name)}
          >
            {name}
          </Button>
        ))}
      </div>
      <div className="h-72 overflow-hidden rounded-lg">
        <Map key={example} center={center} zoom={13}>
          <MapControls />
          {example === 'Places' &&
            places.map(({ name, point }) => (
              <MapMarker key={name} longitude={point[0]} latitude={point[1]}>
                <MarkerContent>
                  <span className="block size-3 rounded-full bg-primary ring-2 ring-background" />
                  <MarkerLabel>{name}</MarkerLabel>
                </MarkerContent>
                <MarkerPopup closeButton>{name}</MarkerPopup>
              </MapMarker>
            ))}
          {example === 'Route' && (
            <MapRoute coordinates={path} progress={progress} color="#60728b">
              <RouteProgress color="#2266ad" />
              <RouteMarker at="progress">
                <MarkerContent />
              </RouteMarker>
            </MapRoute>
          )}
          {example === 'Arcs' && <MapArc data={arcs} />}
          {example === 'Areas' && (
            <MapGeoJSON data={area} fillPaint={{ 'fill-color': '#34847c', 'fill-opacity': 0.5 }} />
          )}
          {example === 'Clusters' && <MapClusterLayer data={points} clusterMaxZoom={14} />}
          <MapCamera />
        </Map>
      </div>
      {example === 'Route' && (
        <label className="flex items-center gap-2 text-sm">
          Route progress
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={progress}
            onChange={event => setProgress(Number(event.target.value))}
          />
        </label>
      )}
    </div>
  )
}
