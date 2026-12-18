import { common } from '@kit.AbilityKit'
import { image } from '@kit.ImageKit'
import { util } from '@kit.ArkTS'
import { AMapPrivacyAgreeStatus, AMapPrivacyInfoStatus, AMapPrivacyShowStatus } from '@amap/amap_lbs_common'
import { AMap, BitmapDescriptorFactory, CameraUpdateFactory, LatLng, MapsInitializer, MapView, MapViewComponent, MapViewManager, Marker, MarkerOptions } from '@amap/amap_lbs_map3d'

export function configuredMapKey(context: common.UIAbilityContext): string {
  try {
    const bytes = context.resourceManager.getRawFileContentSync('nuwax-amap.key')
    return util.TextDecoder.create('utf-8').decodeToString(bytes).trim()
  } catch (_) {
    return ''
  }
}

// MapViewManager is global. A late callback from a previous page must not
// attach to the new view or destroy the new page's map.
export class LocationMap {
  readonly name: string
  private latitude: number
  private longitude: number
  private notify: (loaded: boolean) => void
  private manager?: MapViewManager
  private view?: MapView
  private map?: AMap
  private pin?: Marker
  private moving: Marker[] = []
  private disposed: boolean = false
  private visible: boolean = true

  constructor(id: number, latitude: number, longitude: number, notify: (loaded: boolean) => void) {
    this.name = 'nuwaxLocation' + id.toString()
    this.latitude = latitude
    this.longitude = longitude
    this.notify = notify
  }

  start(context: common.UIAbilityContext, key: string): void {
    MapsInitializer.updatePrivacyShow(AMapPrivacyShowStatus.DidShow, AMapPrivacyInfoStatus.DidContain, context)
    MapsInitializer.updatePrivacyAgree(AMapPrivacyAgreeStatus.DidAgree, context)
    MapsInitializer.setApiKey(key)
    this.manager = MapViewManager.getInstance()
    this.manager.registerMapViewCreatedCallback(this.created)
  }

  private created = (view?: MapView, name?: string): void => {
    if (this.disposed || this.view || !view || (name || view.getMapViewName()) !== this.name) return
    this.view = view
    try {
      view.onCreate()
      if (!this.visible) view.onPause()
      view.getMapAsync((map: AMap): void => {
        if (this.disposed || this.map) return
        try {
          this.map = map
          const center = new LatLng(this.latitude, this.longitude)
          map.setOnMapLoadedListener((): void => {
            if (!this.disposed) this.notify(true)
          })
          map.moveCamera(CameraUpdateFactory.newLatLngZoom(center, 15))
          this.pin = map.addMarker(new MarkerOptions().setPosition(center))
          if (!this.pin) this.notify(false)
        } catch (_) {
          this.notify(false)
        }
      })
    } catch (_) {
      this.notify(false)
    }
  }

  setVisible(visible: boolean): void {
    if (this.disposed || this.visible === visible) return
    this.visible = visible
    try {
      if (visible) this.view?.onResume()
      else this.view?.onPause()
    } catch (_) {
      this.notify(false)
    }
  }

  // Only used by the message-card demo. Keep stable overlays and do not
  // reset the user's camera while participants move.
  demoStep(step: number): void {
    const map = this.map
    if (!map || this.disposed || !this.visible) return
    try {
      if (step < 0) {
        this.clearMoving()
        this.pin?.setIcon(BitmapDescriptorFactory.defaultMarker())
        return
      }
      this.moveMarkers(map, step)
    } catch (_) {
      this.notify(false)
    }
  }

  private moveMarkers(map: AMap, step: number): void {
    const angle = (step % 24) * Math.PI / 12
    for (let i = 0; i < 2; i++) {
      const sign = i === 0 ? 1 : -1
      const point = new LatLng(this.latitude + sign * 0.0014 * Math.sin(angle),
        this.longitude + sign * 0.0017 * Math.cos(angle))
      if (i < this.moving.length) {
        this.moving[i].setPosition(point)
        continue
      }
      const hue = i === 0 ? BitmapDescriptorFactory.HUE_BLUE : BitmapDescriptorFactory.HUE_GREEN
      const icon = BitmapDescriptorFactory.defaultMarker(hue)
      const marker = map.addMarker(new MarkerOptions().setPosition(point).setIcon(icon))
      if (!marker) {
        this.clearMoving()
        this.notify(false)
        return
      }
      this.moving.push(marker)
    }
  }

  // Decode the three bundled demo photos once when the simulation starts.
  // Keep the colored pin if an asset or its decoder is unavailable.
  async demoAvatar(index: number, bytes: ArrayBuffer): Promise<void> {
    const marker = index === 0 ? this.pin : this.moving[index - 1]
    if (!marker || this.disposed || this.moving.length !== 2) return
    const run = this.moving
    let source: image.ImageSource | undefined
    let bitmap: image.PixelMap | undefined
    try {
      source = image.createImageSource(bytes)
      bitmap = await source.createPixelMap({
        desiredSize: { width: 96, height: 96 },
        desiredPixelFormat: image.PixelMapFormat.RGBA_8888
      })
      if (this.disposed || this.moving !== run) return
      const icon = BitmapDescriptorFactory.fromPixelMapSync(bitmap)
      if (icon) marker.setIcon(icon)
    } finally {
      try { await bitmap?.release() } catch (_) {}
      try { await source?.release() } catch (_) {}
    }
  }

  private clearMoving(): void {
    for (const marker of this.moving) {
      try { marker.remove() } catch (_) {}
    }
    this.moving = []
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    try { this.manager?.unregisterMapViewCreatedCallback(this.created) } catch (_) {}
    this.clearMoving()
    this.pin = undefined
    this.map = undefined
    try { this.view?.onDestroy() } catch (_) {}
    this.view = undefined
    this.manager = undefined
  }
}

@Builder
export function buildLocationMap(host: LocationMap) {
  MapViewComponent({ mapViewName: host.name })
    .width('100%').height('100%')
}
