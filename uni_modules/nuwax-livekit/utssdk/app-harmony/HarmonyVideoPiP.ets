import { BuilderNode, FrameNode, NodeController, PiPWindow, UIContext } from '@kit.ArkUI'
import { webview } from '@kit.ArkWeb'
import { BusinessError } from '@kit.BasicServicesKit'

@ObservedV2
class PiPFrame {
  @Trace source: string = ''
}

@ComponentV2
struct PiPImage {
  @Param frame: PiPFrame = new PiPFrame()

  build() {
    Image(this.frame.source).width('100%').height('100%').objectFit(ImageFit.Contain).backgroundColor('#101827')
  }
}

@Builder
function buildPiPImage(frame: PiPFrame) {
  PiPImage({ frame })
}

class PiPContent extends NodeController {
  readonly frame: PiPFrame = new PiPFrame()
  private node?: BuilderNode<[PiPFrame]>

  makeNode(context: UIContext): FrameNode | null {
    this.node = new BuilderNode<[PiPFrame]>(context)
    this.node.build(wrapBuilder(buildPiPImage), this.frame)
    return this.node.getFrameNode()
  }
}

export class HarmonyVideoPiP {
  readonly surface: XComponentController = new XComponentController()
  private readonly content: PiPContent = new PiPContent()
  private controller?: PiPWindow.PiPController
  private surfaceGeneration: number = 0
  private enabled: boolean = false
  private armed: boolean = false
  private foreground: boolean = true
  private active: boolean = false
  private mediaHidden: boolean = false
  private hiddenTimer: number = -1
  private frameTimer: number = -1
  private sampling: boolean = false
  private readonly web: webview.WebviewController
  private readonly template: PiPWindow.PiPTemplateType
  private readonly width: number
  private readonly height: number
  private readonly onMediaHidden: (hidden: boolean) => void

  constructor(
    web: webview.WebviewController,
    template: PiPWindow.PiPTemplateType,
    width: number,
    height: number,
    onMediaHidden: (hidden: boolean) => void = (_hidden: boolean): void => {}
  ) {
    this.web = web
    this.template = template
    this.width = width
    this.height = height
    this.onMediaHidden = onMediaHidden
  }

  attach(uiContext: UIContext): void {
    const context = uiContext.getHostContext()
    if (!context || !PiPWindow.isPiPEnabled()) return
    const generation = ++this.surfaceGeneration
    PiPWindow.create({
      context, componentController: this.surface, templateType: this.template,
      contentWidth: this.width, contentHeight: this.height, customUIController: this.content
    }).then(controller => {
      if (generation !== this.surfaceGeneration) return
      this.controller = controller
      controller.on('stateChange', (state) => {
        if (generation === this.surfaceGeneration) this.changeState(state)
      })
      this.arm(this.enabled && this.foreground)
    }).catch((error: BusinessError) => {
      console.warn('[HarmonyVideoPiP] create failed code=' + error.code)
    })
  }

  detach(): void {
    this.setEnabled(false)
    this.surfaceGeneration++
    this.controller = undefined
    this.syncMediaVisibility()
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return
    this.enabled = enabled
    this.arm(enabled && this.foreground)
    if (!enabled && this.active) {
      this.setActive(false)
      this.controller?.stopPiP().catch(() => {})
    }
    this.syncMediaVisibility()
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return
    this.foreground = foreground
    if (foreground) this.arm(this.enabled)
    this.syncMediaVisibility()
  }

  postFrame(source: string): void {
    if (!this.active || source.length > 160000) return
    if (source.length === 0 || source.startsWith('data:image/jpeg;base64,')) this.content.frame.source = source
  }

  private arm(enabled: boolean): void {
    if (!this.controller || this.armed === enabled) return
    try {
      this.controller.setAutoStartEnabled(enabled)
      this.armed = enabled
    } catch (error) {
      this.armed = false
      console.warn('[HarmonyVideoPiP] auto start failed code=' + (error as BusinessError).code)
    }
  }

  private changeState(state: PiPWindow.PiPState): void {
    if (state === PiPWindow.PiPState.STARTED) {
      if (this.enabled) this.setActive(true)
      else this.controller?.stopPiP().catch(() => {})
    }
    if (state === PiPWindow.PiPState.STOPPED || state === PiPWindow.PiPState.ERROR) {
      this.setActive(false)
    }
    this.syncMediaVisibility()
  }

  private syncMediaVisibility(): void {
    if (this.hiddenTimer >= 0) clearTimeout(this.hiddenTimer)
    this.hiddenTimer = -1
    if (this.foreground || this.active) this.updateMediaHidden(false)
    else if (this.armed) {
      // System auto-start completes after the main window's background callback.
      this.hiddenTimer = setTimeout(() => {
        this.hiddenTimer = -1
        this.updateMediaHidden(true)
      }, 500)
    } else this.updateMediaHidden(true)
  }

  private updateMediaHidden(hidden: boolean): void {
    if (this.mediaHidden === hidden) return
    this.mediaHidden = hidden
    this.onMediaHidden(hidden)
  }

  private setActive(active: boolean): void {
    if (this.active === active) return
    this.active = active
    if (active) {
      try { this.web.onActive() } catch (_) {}
      this.sample()
      this.frameTimer = setInterval(() => this.sample(), 100)
    } else {
      clearInterval(this.frameTimer)
      this.frameTimer = -1
      this.content.frame.source = ''
      try { this.web.runJavaScript('window.nuwaxVideoPiP?.stop()').catch(() => {}) } catch (_) {}
    }
  }

  private sample(): void {
    if (this.sampling) return
    this.sampling = true
    try {
      this.web.runJavaScript('window.nuwaxVideoPiP?.sample()')
        .catch(() => {}).finally(() => { this.sampling = false })
    } catch (_) {
      this.sampling = false
    }
  }
}

@Component
export struct HarmonyVideoPiPSurface {
  pip: HarmonyVideoPiP | undefined = undefined

  build() {
    XComponent({ type: XComponentType.SURFACE, controller: this.pip?.surface })
      .width(1).height(1).hitTestBehavior(HitTestMode.None)
      .onLoad(() => this.pip?.attach(this.getUIContext()))
      .onDestroy(() => this.pip?.detach())
  }
}
