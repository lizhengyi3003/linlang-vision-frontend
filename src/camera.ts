import { onBeforeUnmount, ref, watch } from 'vue'
import { businessReady, connection, ensureAvailable, probeStatus } from './api'

export function useCamera() {
  const devices = ref<MediaDeviceInfo[]>([])
  const device = ref('')
  const active = ref(false)
  const opening = ref(false)
  const activeDeviceId = ref('')
  const message = ref('')
  const streamState = ref('')
  let stream: MediaStream | undefined
  let socket: WebSocket | undefined
  let timer: number | undefined
  let preview: HTMLVideoElement | undefined
  let busy = false
  let generation = 0
  let mediaGeneration = 0
  let enumerationGeneration = 0

  async function refreshDevices() {
    if (!businessReady.value) return
    const run = generation
    const mediaRun = mediaGeneration
    const request = ++enumerationGeneration
    if (navigator.mediaDevices) {
      const found = await navigator.mediaDevices.enumerateDevices()
      if (run !== generation || mediaRun !== mediaGeneration || request !== enumerationGeneration || !businessReady.value) return
      devices.value = found.filter(item => item.kind === 'videoinput')
      if (!active.value && (!device.value || !devices.value.some(item => item.deviceId === device.value))) {
        device.value = devices.value.find(item => /FHD|integrated|front/i.test(item.label))?.deviceId
          ?? devices.value[0]?.deviceId ?? ''
      }
    }
  }

  function releaseMedia() {
    const oldStream = stream
    const oldPreview = preview
    stream = undefined
    preview = undefined
    activeDeviceId.value = ''
    busy = false
    if (oldPreview) oldPreview.srcObject = null
    oldStream?.getTracks().forEach(track => track.stop())
  }

  function stop() {
    generation += 1
    mediaGeneration += 1
    active.value = false
    opening.value = false
    streamState.value = ''
    window.clearInterval(timer)
    timer = undefined
    const oldSocket = socket
    socket = undefined
    oldSocket?.close(1000)
    releaseMedia()
  }

  function connect(run: number) {
    if (run !== generation || !preview || !businessReady.value) return
    streamState.value = '连接中'
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const connection = new WebSocket(protocol + '//' + location.host + '/ws/cameras/laptop/ingest')
    socket = connection
    const canvas = document.createElement('canvas')
    canvas.width = 1280
    canvas.height = 720
    const context = canvas.getContext('2d')
    if (!context) {
      stop()
      message.value = '无法创建摄像头画布'
      return
    }
    let inFlight = false
    connection.onopen = () => {
      if (socket !== connection || run !== generation || timer !== undefined) return
      message.value = ''
      if (!opening.value) streamState.value = '采集中'
      timer = window.setInterval(() => {
        const video = preview
        if (socket !== connection || connection.readyState !== WebSocket.OPEN
            || opening.value || !video || connection.bufferedAmount || video.readyState < 2
            || !video.videoWidth || !video.videoHeight || inFlight || busy) return
        const mediaRun = mediaGeneration
        context.fillStyle = '#000'
        context.fillRect(0, 0, canvas.width, canvas.height)
        const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight)
        const width = video.videoWidth * scale
        const height = video.videoHeight * scale
        context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
        busy = true
        canvas.toBlob(blob => {
          if (socket !== connection || run !== generation || mediaRun !== mediaGeneration || opening.value) return
          busy = false
          if (blob && blob.size <= 393216 && connection.readyState === WebSocket.OPEN) {
            inFlight = true
            connection.send(blob)
          }
        }, 'image/jpeg', 0.72)
      }, 200)
    }
    connection.onmessage = () => { inFlight = false }
    connection.onclose = event => {
      if (socket !== connection || run !== generation) return
      window.clearInterval(timer)
      busy = false
      if (event.code === 4403 || event.code === 4409 || event.code === 1009) {
        stop()
        message.value = event.code === 4409 ? '这路摄像头正在由另一个会话采集' : '视频连接已停止，请检查权限'
      } else {
        stop()
        message.value = '推流连接中断，摄像头已释放；服务恢复后请手动开启'
        void probeStatus()
      }
    }
  }

  async function openMedia(run: number, selected: string) {
    const request = ++mediaGeneration
    const current = () => run === generation && request === mediaGeneration && active.value && businessReady.value
    opening.value = true
    message.value = ''
    streamState.value = socket ? '正在切换摄像头，请稍候' : '等待摄像头授权'
    releaseMedia()
    let media: MediaStream | undefined
    let video: HTMLVideoElement | undefined
    const discard = () => {
      media?.getTracks().forEach(track => track.stop())
      if (video) video.srcObject = null
    }
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 1280 }, height: { ideal: 720 },
          ...(selected ? { deviceId: { exact: selected } } : { facingMode: 'user' }) },
      })
      if (!current()) { discard(); return }
      stream = media
      const track = media.getVideoTracks()[0]
      if (!track || track.readyState === 'ended') throw new DOMException('', 'NotFoundError')
      const actual = track.getSettings().deviceId ?? ''
      if (selected && actual !== selected) throw new DOMException('', 'DeviceMismatchError')
      track.addEventListener('ended', () => {
        if (current() && stream === media) { stop(); message.value = '摄像头已断开，请重新选择设备后手动启动' }
      })
      video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.srcObject = media
      preview = video
      await video.play()
      if (!current()) { discard(); return }
      if (media.getVideoTracks()[0]?.readyState === 'ended') throw new DOMException('', 'NotFoundError')
      activeDeviceId.value = actual
      device.value = actual || selected
      opening.value = false
      if (!socket) connect(run)
      else streamState.value = socket.readyState === WebSocket.OPEN ? '采集中' : '连接中'
      void refreshDevices().catch(() => undefined)
    } catch (error) {
      if (!current()) { discard(); return }
      stop()
      const name = error instanceof DOMException ? error.name : ''
      message.value = name === 'NotAllowedError'
        ? '浏览器拒绝了摄像头访问，请在站点设置中允许后手动启动'
        : name === 'NotFoundError' || name === 'OverconstrainedError'
          ? '所选摄像头不存在或已断开，请重新选择设备后手动启动'
          : name === 'DeviceMismatchError'
            ? '浏览器未返回所选摄像头，采集已停止；请重新选择设备后手动启动'
            : '无法打开摄像头，采集已停止；请检查设备是否正被使用后手动启动'
    }
  }

  async function start() {
    if (active.value) return
    if (!ensureAvailable()) { message.value = '服务或登录状态尚未确认，暂不能启动采集'; return }
    if (!navigator.mediaDevices?.getUserMedia) {
      message.value = '请使用 HTTPS 或本机 localhost 打开系统以使用摄像头'
      return
    }
    active.value = true
    await openMedia(++generation, device.value)
  }

  async function selectDevice(selected: string) {
    if (!ensureAvailable()) { message.value = '服务或登录状态尚未确认，暂不能切换摄像头'; return }
    if (selected === device.value && (opening.value || !active.value || selected === activeDeviceId.value)) return
    device.value = selected
    if (!active.value) { mediaGeneration += 1; return }
    await openMedia(generation, selected)
  }

  watch(() => [businessReady.value, connection.generation], () => { if (!businessReady.value || active.value) stop() }, { flush: 'sync' })
  onBeforeUnmount(stop)
  return { devices, device, active, opening, activeDeviceId, message, streamState, refreshDevices, selectDevice, start, stop }
}

export type CameraControl = ReturnType<typeof useCamera>
