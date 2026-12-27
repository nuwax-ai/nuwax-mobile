import { webview } from '@kit.ArkWeb'
import { image } from '@kit.ImageKit'
import { abilityAccessCtrl } from '@kit.AbilityKit'
import { runningLock } from '@kit.BasicServicesKit'
import { util } from '@kit.ArkTS'
import { PiPWindow, window } from '@kit.ArkUI'
import { VoipBridge } from '@uni_modules/nuwax-voip'
import { HarmonyVideoPiP, HarmonyVideoPiPSurface } from '@uni_modules/nuwax-livekit'

const voipMediaOrigin = 'https://nuwax-voip.invalid'
const voipMediaURL = voipMediaOrigin + '/media.html'

class CallProximityLock {
  private lock: runningLock.RunningLock | undefined
  private wanted: boolean = false
  private pending: boolean = false
  private supported: boolean = true

  update(wanted: boolean): void {
    this.wanted = wanted
    try {
      const lock = this.lock
      if (lock) {
        if (wanted && !lock.isHolding()) lock.hold(-1)
        else if (!wanted && lock.isHolding()) lock.unhold()
        return
      }
      if (!wanted || this.pending || !this.supported) return
      const kind = runningLock.RunningLockType.PROXIMITY_SCREEN_CONTROL
      this.supported = runningLock.isSupported(kind)
      if (!this.supported) return
      this.pending = true
      runningLock.create('NuwaxVoipEarpiece', kind).then(created => {
        this.lock = created
        this.update(this.wanted)
      }).catch(() => { this.supported = false }).finally(() => { this.pending = false })
    } catch (_) {}
  }
}

class MediaProxy {
  private readonly pip: HarmonyVideoPiP

  constructor(pip: HarmonyVideoPiP) { this.pip = pip }
  postMessage(raw: string): void { VoipBridge.mediaEvent(raw) }
  postPiPFrame(source: string): void { this.pip.postFrame(source) }
}

function callTextShadow(video: boolean): ShadowOptions {
  return { radius: video ? 4 : 0, color: video ? '#D9000000' : Color.Transparent, offsetX: 0, offsetY: 0 }
}

@Component
struct NuwaxCallControl {
  @Prop icon: string = ''
  @Prop label: string = ''
  @Prop tone: string = 'default'
  @Prop selected: boolean = false
  @Prop large: boolean = false
  @Prop dense: boolean = false
  @Prop disabled: boolean = false
  @Prop withShadow: boolean = false
  onPress: () => void = () => {}

  build() {
    Button({ type: ButtonType.Normal, stateEffect: true }) {
      Column() {
        Row() {
          Image($rawfile('voip/call-icons/' + this.icon + (this.selected ? '-ink.png' : '-white.png')))
            .width(30).height(30).objectFit(ImageFit.Contain)
        }
        .justifyContent(FlexAlign.Center).width(this.large ? 72 : 62).height(this.large ? 72 : 62)
        .borderRadius(this.large ? 36 : 31)
        .backgroundColor(this.tone === 'danger' ? '#EE4D5A' : this.tone === 'success' ? '#16B866' :
          this.selected ? Color.White : '#24FFFFFF')
        Text(this.label).fontColor(Color.White).fontSize(this.dense ? 12 : 13).textAlign(TextAlign.Center)
          .textShadow(callTextShadow(this.withShadow))
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).margin({ top: 12 })
      }.width('100%').height('100%')
    }
    .padding(0).backgroundColor(Color.Transparent).borderRadius(18)
    .width(this.dense ? 72 : this.large ? 96 : 88).height(114)
    .enabled(!this.disabled).opacity(this.disabled ? 0.5 : 1)
    .accessibilityText(this.label).onClick(() => this.onPress())
  }
}

@Entry
@Component
struct NuwaxVoipMedia {
  private web: webview.WebviewController = new webview.WebviewController()
  private pip: HarmonyVideoPiP = new HarmonyVideoPiP(this.web, PiPWindow.PiPTemplateType.VIDEO_CALL, 216, 320,
    (hidden: boolean) => VoipBridge.media(JSON.stringify({ op: 'background', hidden })))
  private proxy: MediaProxy = new MediaProxy(this.pip)
  private mediaVisibilityChanged: (foreground: boolean) => void = (foreground: boolean) => {
    this.pip.setForeground(foreground)
  }
  private timer = -1
  private closeTimer = -1
  private visible = false
  private displayedCallId = ''
  private requestedAudioRoute: string = ''
  private requestedAudioRouteAt: number = 0
  private proximity: CallProximityLock = new CallProximityLock()
  @State private lastPeer: string = ''
  @State private lastVideo: boolean = false
  @State private avatar: image.PixelMap | undefined = undefined
  @State private revision: number = 0
  @State private previewTop: number = 64
  private avatarReference: string = ''
  private avatarRequest: number = 0
  private listener: () => void = () => { this.refreshCall() }

  private isMediaAsset(url: string, name: string): boolean {
    return url === voipMediaOrigin + '/' + name
  }

  private mediaAssetNotFound(): WebResourceResponse {
    const response = new WebResourceResponse()
    response.setResponseData('')
    response.setResponseMimeType('text/plain')
    response.setResponseEncoding('utf-8')
    response.setResponseCode(404)
    response.setReasonMessage('Not Found')
    response.setResponseIsReady(true)
    return response
  }

  private mediaAssetResponse(url: string): WebResourceResponse {
    let name = ''
    let mime = ''
    if (this.isMediaAsset(url, 'media.html')) { name = 'media.html'; mime = 'text/html' }
    else if (this.isMediaAsset(url, 'media.js')) { name = 'media.js'; mime = 'text/javascript' }
    else if (this.isMediaAsset(url, 'harmony.css')) { name = 'harmony.css'; mime = 'text/css' }
    else return this.mediaAssetNotFound()
    const context = VoipBridge.mediaContext
    if (!context) return this.mediaAssetNotFound()
    try {
      const bytes = context.resourceManager.getRawFileContentSync('voip/' + name)
      const response = new WebResourceResponse()
      response.setResponseData(util.TextDecoder.create('utf-8').decodeToString(bytes))
      response.setResponseMimeType(mime)
      response.setResponseEncoding('utf-8')
      response.setResponseCode(200)
      response.setReasonMessage('OK')
      response.setResponseIsReady(true)
      return response
    } catch (_) { return this.mediaAssetNotFound() }
  }

  aboutToAppear(): void {
    VoipBridge.controller = this.web
    VoipBridge.mediaReady = false
    VoipBridge.mediaVisibilityChanged = this.mediaVisibilityChanged
    VoipBridge.listeners.push(this.listener)
    this.refreshCall()
  }

  onPageShow(): void {
    this.visible = true
    const context = VoipBridge.mediaContext
    if (context) window.getLastWindow(context).then(current => {
      if (!this.visible || VoipBridge.mediaContext !== context) return
      const inset = current.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM).topRect.height
      this.previewTop = Math.max(0, 64 - this.getUIContext().px2vp(inset))
    }).catch(() => {})
    VoipBridge.refreshAudioRoute()
    this.refreshCall()
    if (this.timer < 0) this.timer = setInterval(() => {
      this.revision++
      VoipBridge.refreshAudioRoute()
      this.updateProximity()
    }, 1000)
  }

  onPageHide(): void {
    this.visible = false
    this.requestedAudioRoute = ''
    if (this.timer >= 0) clearInterval(this.timer)
    this.timer = -1
    this.cancelClose()
    this.proximity.update(false)
  }

  aboutToDisappear(): void {
    this.onPageHide()
    if (VoipBridge.mediaVisibilityChanged === this.mediaVisibilityChanged) VoipBridge.mediaVisibilityChanged = undefined
    this.pip.detach()
    this.avatarRequest++
    this.avatar?.release().catch(() => {})
    this.avatar = undefined
    VoipBridge.listeners = VoipBridge.listeners.filter(callback => callback !== this.listener)
  }

  private cancelClose(): void {
    if (this.closeTimer >= 0) clearTimeout(this.closeTimer)
    this.closeTimer = -1
  }

  private refreshCall(): void {
    const call = VoipBridge.current
    this.pip.setEnabled(call?.state === 'active' && call.mediaType === 'video' && VoipBridge.connected &&
      (VoipBridge.camera || VoipBridge.remoteVideo))
    if (call) {
      this.cancelClose()
      if (this.displayedCallId !== call.callId) this.requestedAudioRoute = ''
      this.displayedCallId = call.callId
      const outgoing = call.callerId === VoipBridge.configuration?.userId
      this.lastPeer = (outgoing ? call.calleeDisplayName : call.callerDisplayName) || call.displayName
      this.lastVideo = call.mediaType === 'video'
      const reference = (outgoing ? call.calleeAvatar : call.callerAvatar) ?? ''
      if (reference !== this.avatarReference) {
        this.avatarReference = reference
        this.loadAvatar(reference, call.callId)
      }
      this.showAudioRouteFeedback()
    } else if (this.visible && this.displayedCallId && this.closeTimer < 0) {
      this.closeTimer = setTimeout(() => {
        this.closeTimer = -1
        if (this.visible && !VoipBridge.current) this.minimize()
      }, 3000)
    }
    this.updateProximity()
    this.revision++
  }

  /** 头像统一走 VoipBridge.loadCallAvatar（受保护地址带 Bearer），不再让 ArkUI 直连 /api/f/。 */
  private loadAvatar(reference: string, callId: string): void {
    const request = ++this.avatarRequest
    this.avatar = undefined
    if (!reference) return
    // 通话头像为 104vp，按高密度屏幕保留足够的解码像素。
    VoipBridge.loadCallAvatar(reference, 448).then((picture: image.PixelMap | null) => {
      if (request !== this.avatarRequest || VoipBridge.current?.callId !== callId) {
        picture?.release().catch(() => {})
        return
      }
      this.avatar = picture ?? undefined
    }).catch(() => {})
  }

  private updateProximity(): void {
    const call = VoipBridge.current
    this.proximity.update(this.visible && VoipBridge.mediaForeground && VoipBridge.connected &&
      call?.state === 'active' && call.mediaType === 'audio' && VoipBridge.audioRoute === 'earpiece')
  }

  private label(key: string): string {
    this.revision
    return VoipBridge.configuration?.labels?.[key] ?? ''
  }

  private phase(): string {
    this.revision
    const call = VoipBridge.current
    if (!call) return 'ended'
    if (call.state === 'ringing') return call.calleeId === VoipBridge.configuration?.userId ? 'incoming' : 'dialing'
    if (VoipBridge.reconnecting) return 'reconnecting'
    if (call.state === 'active' && VoipBridge.connected && VoipBridge.peerReady) return 'active'
    return 'connecting'
  }

  private status(): string {
    if (this.phase() === 'ended' && VoipBridge.lastMediaEndReason === 'mediaFailed') return this.label('mediaConnectionFailed')
    if (this.phase() === 'ended' && VoipBridge.lastMediaEndReason === 'connectionTimeout') return this.label('connectionTimeout')
    if (this.phase() === 'ended' && VoipBridge.lastMediaEndReason === 'disconnected') return this.label('interruptedEnd')
    if (this.phase() !== 'active') return this.label(this.phase())
    const seconds = Math.max(0, Math.floor((Date.now() - (VoipBridge.current?.connectedAt ?? Date.now())) / 1000))
    return `${Math.floor(seconds / 60)}`.padStart(2, '0') + ':' + `${seconds % 60}`.padStart(2, '0')
  }

  private mediaWarnings(): string {
    this.revision
    const warnings: string[] = []
    VoipBridge.mediaIssues.forEach((code: string, device: string) => {
      const label = this.label(device)
      if (label) warnings.push(label.replace('{reason}', this.label('mediaIssue_' + code)))
    })
    return warnings.join('\n')
  }

  private peerName(): string {
    this.revision
    return this.lastPeer || this.label('title')
  }

  private showVideo(): boolean {
    const phase = this.phase()
    return this.lastVideo && (phase === 'connecting' || phase === 'reconnecting' || phase === 'active')
  }

  private showRemoteVideo(): boolean {
    return this.showVideo() && VoipBridge.remoteVideo
  }

  private microphone(): boolean {
    this.revision
    return VoipBridge.microphone
  }

  private camera(): boolean {
    this.revision
    return VoipBridge.camera
  }

  private speaker(): boolean {
    this.revision
    return VoipBridge.speakerEnabled
  }

  private audioOutputIcon(): string {
    const route = VoipBridge.audioRoute
    return this.speaker() || route === 'bluetooth' || route === 'headset' ? 'speaker' : 'speaker-off'
  }

  private audioOutputLabel(): string {
    if (VoipBridge.audioRoutePending) return this.label('connecting')
    const route = VoipBridge.audioRoute
    if (route === 'bluetooth' || route === 'headset') return this.label(route)
    return this.label(this.speaker() ? 'speakerOn' : 'speakerOff')
  }

  private toggleSpeaker(): void {
    if (!this.visible || !VoipBridge.current || VoipBridge.audioRoutePending) return
    const enable = !this.speaker()
    this.requestedAudioRoute = enable ? 'speaker' : 'earpiece'
    this.requestedAudioRouteAt = Date.now()
    this.sendControl('speaker', enable)
  }

  private showAudioRouteFeedback(): void {
    if (!this.visible || this.requestedAudioRoute.length === 0) return
    if (Date.now() - this.requestedAudioRouteAt > 5000) {
      this.requestedAudioRoute = ''
      return
    }
    if (VoipBridge.audioRoutePending || VoipBridge.audioRoute !== this.requestedAudioRoute) return
    this.requestedAudioRoute = ''
    const message = this.label(VoipBridge.audioRoute === 'speaker' ? 'speakerOn' : 'switchedToEarpiece')
    if (message.length === 0) return
    try { this.getUIContext().getPromptAction().showToast({ message, duration: 1500 }) } catch (_) {}
  }

  private sendControl(op: string, enabled?: boolean): void {
    VoipBridge.execute(JSON.stringify({
      op, enabled, scope: VoipBridge.configuration?.scope, callId: VoipBridge.current?.callId
    }))
  }

  private leaveCall(): void {
    VoipBridge.action(this.phase() === 'incoming' ? 'reject' : this.phase() === 'dialing' ? 'cancel' : 'end')
  }

  private minimize(): void {
    this.cancelClose()
    if (!VoipBridge.current) this.displayedCallId = ''
    VoipBridge.emit('minimize')
    this.proximity.update(false)
    const context = VoipBridge.mediaContext
    if (context) context.startAbility({
      bundleName: context.abilityInfo.bundleName,
      moduleName: context.abilityInfo.moduleName,
      abilityName: 'EntryAbility'
    }).catch(() => {})
  }

  onBackPress(): boolean {
    this.minimize()
    return true
  }

  @Builder private header() {
    Row() {
      Button({ type: ButtonType.Normal, stateEffect: true }) {
        Row({ space: 7 }) {
          Image($rawfile('voip/call-icons/minimize-white.png')).width(20).height(20)
          Text(this.label('minimize')).fontSize(12).fontColor('#B3FFFFFF').maxLines(1)
            .textShadow(callTextShadow(this.lastVideo))
        }.width('100%').alignItems(VerticalAlign.Center)
      }.padding(0).width(104).height(44).backgroundColor(Color.Transparent)
        .accessibilityText(this.label('minimize')).onClick(() => this.minimize())
      Text(this.label(this.lastVideo ? 'video' : 'audio')).layoutWeight(1)
        .fontSize(13).fontColor('#99FFFFFF').textAlign(TextAlign.Center).maxLines(1)
        .textShadow(callTextShadow(this.lastVideo))
      Blank().width(104).height(44)
    }.width('100%').height(48).alignItems(VerticalAlign.Center).padding({ left: 16, right: 16 })
  }

  @Builder private identity() {
    Column() {
      if (!this.showRemoteVideo()) {
        Stack() {
          Stack() {
            // 首字圆常驻垫底：真图未到/加载失败也绝不空白，且出图是叠加而不是替换节点。
            Text(this.peerName().slice(0, 1)).fontSize(44).fontWeight(FontWeight.Medium).fontColor('#F0F5F2')
            if (this.avatar !== undefined) {
              Image(this.avatar).width('100%').height('100%').objectFit(ImageFit.Cover)
                .borderRadius(52)
            }
          }.width(104).height(104).backgroundColor('#71867C').borderRadius(52).clip(true)
        }.width(116).height(116).border({ width: 1, color: '#1AFFFFFF', radius: 58 }).margin({ bottom: 25 })
      }
      Text(this.peerName()).width('100%').fontSize(this.showRemoteVideo() ? 20 : 28).fontWeight(FontWeight.Bold)
        .fontColor(Color.White).textAlign(this.showRemoteVideo() ? TextAlign.Start : TextAlign.Center)
        .textShadow(callTextShadow(this.lastVideo))
        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      Row({ space: 9 }) {
        if (this.phase() !== 'ended') {
          Circle().width(5).height(5).fill(this.phase() === 'active' ? '#32D68A' : '#C4D2CA')
        }
        Text(this.status()).fontSize(this.phase() === 'active' ? 20 : 15)
          .fontColor(this.phase() === 'active' ? Color.White : '#ADFFFFFF')
          .textShadow(callTextShadow(this.lastVideo))
      }.constraintSize({ minHeight: 24 }).margin({ top: 14 })
      if (this.mediaWarnings().length > 0) {
        Text(this.mediaWarnings()).fontSize(13).fontColor('#DDFFFFFF').margin({ top: 8 })
          .textShadow(callTextShadow(this.lastVideo))
      }
    }.width('100%').alignItems(this.showRemoteVideo() ? HorizontalAlign.Start : HorizontalAlign.Center)
      .padding({ top: this.showRemoteVideo() ? 14 : 48, left: 28, right: this.showRemoteVideo() ? 128 : 28 })
  }

  @Builder private callDock() {
    Column() {
      if (this.phase() === 'incoming') {
        Row() {
          NuwaxCallControl({
            icon: 'hangup', label: this.label('reject'), tone: 'danger', large: true,
            withShadow: this.lastVideo,
            onPress: () => this.leaveCall()
          })
          NuwaxCallControl({
            icon: 'phone', label: this.label('answerAudio'), tone: this.lastVideo ? 'default' : 'success', large: true,
            withShadow: this.lastVideo,
            onPress: () => { VoipBridge.action('accept', 'audio') }
          })
          if (this.lastVideo) {
            NuwaxCallControl({
              icon: 'video', label: this.label('answerVideo'), tone: 'success', large: true,
              withShadow: this.lastVideo,
              onPress: () => { VoipBridge.action('accept', 'video') }
            })
          }
        }.width('100%').justifyContent(FlexAlign.SpaceBetween)
          .padding({ left: this.lastVideo ? 0 : 18, right: this.lastVideo ? 0 : 18 })
      } else if (this.phase() === 'ended') {
        NuwaxCallControl({
          icon: 'close', label: this.label('close') || this.label('minimize'), large: true,
          withShadow: this.lastVideo,
          onPress: () => this.minimize()
        })
      } else {
        if (this.lastVideo) {
          Row() {
            this.microphoneControl(true)
            NuwaxCallControl({
              icon: this.camera() ? 'video' : 'video-off', label: this.label(this.camera() ? 'cameraOff' : 'cameraOn'),
              selected: !this.camera(), dense: true, withShadow: this.lastVideo,
              onPress: () => this.sendControl('camera', !this.camera())
            })
            NuwaxCallControl({
              icon: 'switch-camera', label: this.label('switchCamera'), dense: true, withShadow: this.lastVideo,
              disabled: !this.camera() || VoipBridge.cameraSwitching,
              onPress: () => this.sendControl('switchCamera')
            })
            this.speakerControl(true)
          }.width('100%').justifyContent(FlexAlign.SpaceBetween).margin({ bottom: 10 })
        }
        Row() {
          if (!this.lastVideo) {
            this.microphoneControl(false)
          }
          NuwaxCallControl({
            icon: 'hangup', label: this.label('hangup'), tone: 'danger', large: true,
            withShadow: this.lastVideo,
            onPress: () => this.leaveCall()
          })
          if (!this.lastVideo) {
            this.speakerControl(false)
          }
        }.width('100%').justifyContent(this.lastVideo ? FlexAlign.Center : FlexAlign.SpaceBetween)
      }
    }.width('100%').constraintSize({ maxWidth: 420 }).padding({ left: 16, right: 16, bottom: 12 })
  }

  @Builder private microphoneControl(dense: boolean) {
    NuwaxCallControl({
      icon: this.microphone() ? 'microphone' : 'microphone-off', label: this.label(this.microphone() ? 'mute' : 'unmute'),
      selected: !this.microphone(), dense: dense, withShadow: this.lastVideo,
      onPress: () => this.sendControl('microphone', !this.microphone())
    })
  }

  @Builder private speakerControl(dense: boolean) {
    NuwaxCallControl({
      icon: this.audioOutputIcon(),
      label: this.audioOutputLabel(),
      selected: !VoipBridge.audioRoutePending && this.speaker(), disabled: VoipBridge.audioRoutePending,
      dense: dense, withShadow: this.lastVideo, onPress: () => this.toggleSpeaker()
    })
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      HarmonyVideoPiPSurface({ pip: this.pip })
      Column()
        .width('100%').height('100%')
        .linearGradient({ direction: GradientDirection.Bottom, colors: [['#46534F', 0], ['#202827', 1]] })
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        .hitTestBehavior(HitTestMode.None)
      Web({ src: voipMediaURL, controller: this.web })
        .width('100%').height('100%').opacity(this.showVideo() ? 1 : 0)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        .javaScriptAccess(true).fileAccess(true).domStorageAccess(false).mediaPlayGestureAccess(false)
        .javaScriptProxy({
          object: this.proxy, name: 'NuwaxVoip', methodList: ['postMessage', 'postPiPFrame'], controller: this.web
        })
        .onTitleReceive(event => {
          if (event.title.startsWith('{"type":')) VoipBridge.mediaEvent(event.title)
        })
        .onLoadIntercept(event => {
          return event.data.isMainFrame() && !this.isMediaAsset(event.data.getRequestUrl(), 'media.html')
        })
        .onInterceptRequest(event => this.mediaAssetResponse(event.request.getRequestUrl()))
        .onPermissionRequest(event => {
          const context = VoipBridge.mediaContext, call = VoipBridge.current, config = VoipBridge.configuration
          if (!context || !call || call.callId !== VoipBridge.mediaId) { event.request.deny(); return }
          const outgoingSetup = call.state === 'ringing' && VoipBridge.business() &&
            call.callerId === config?.userId && call.callerDeviceId === config?.deviceId
          if (!outgoingSetup && !['connecting', 'active'].includes(call.state)) { event.request.deny(); return }
          const manager = abilityAccessCtrl.createAtManager(), token = context.applicationInfo.accessTokenId
          const resources = event.request.getAccessibleResource().filter(resource => {
            if (resource === ProtectedResourceType.AUDIO_CAPTURE) return manager.checkAccessTokenSync(token, 'ohos.permission.MICROPHONE') === 0
            if (resource === ProtectedResourceType.VIDEO_CAPTURE) return call.mediaType === 'video' && manager.checkAccessTokenSync(token, 'ohos.permission.CAMERA') === 0
            return false
          })
          if (resources.length > 0) event.request.grant(resources); else event.request.deny()
        })
      if (this.showVideo()) {
        // Match the video layer's full-screen bounds before anchoring the shade.
        // Expanding only the short gradient can leave the navigation area unshaded.
        Stack({ alignContent: Alignment.Bottom }) {
          Column().width('100%').height(320).linearGradient({
            direction: GradientDirection.Bottom, colors: [[Color.Transparent, 0], ['#D9000000', 1]]
          })
        }.width('100%').height('100%')
          .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
          .hitTestBehavior(HitTestMode.None)
      }
      Column() {
        this.header()
        this.identity()
        Blank()
        this.callDock()
      }.width('100%').height('100%')
      if (this.showVideo() && VoipBridge.camera && VoipBridge.remoteVideo) {
        Column() {
          Row() {
            Blank()
            Button({ type: ButtonType.Normal, stateEffect: false }) {}
              .width(94).height(138).padding(0).backgroundColor(Color.Transparent)
              .accessibilityText(this.label('swapVideo'))
              .onClick(() => {
                const call = VoipBridge.current
                if (call) VoipBridge.media(JSON.stringify({ op: 'swapVideo', callId: call.callId }))
              })
          }.width('100%').padding({ top: this.previewTop, right: 16 })
          Blank()
        }.width('100%').height('100%').expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
          .hitTestBehavior(HitTestMode.Transparent)
      }
    }.width('100%').height('100%')
  }
}
