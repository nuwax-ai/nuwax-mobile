// Local Vue page. The demo never reads device location.
(() => {
  const { createApp, h, ref, onMounted, onUnmounted } = Vue;
  const demoPoints = '104.098958,30.537333;104.100658,30.538733;104.097258,30.535933';
  const isDemo = () => location.hash === '#demo';
  const isPicker = () => location.hash.startsWith('#pick/');
  const readPoints = () => (isDemo() ? demoPoints : location.hash.slice(isPicker() ? 6 : 1).split('/')[0]).split(';').slice(0, 10)
    .filter(pair => /^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(pair))
    .map(pair => pair.split(',').map(Number))
    .filter(([lng, lat]) => Math.abs(lng) <= 180 && Math.abs(lat) <= 90)
    .map(([lng, lat]) => {
      const sin = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180);
      return [(lng + 180) / 360, .5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
    });
  // The three sample tracks run on a shared clock. Position is offset from
  // each fixed demo point in world pixels at zoom 16, independent of panning.
  const members = [
    ['casual-woman', 1, 0, 40, 22],
    ['plaid-shirt-man', 0, 1, 54, 28],
    ['female-developer', 1, 0, 52, 34],
  ];
  const markers = ref(readPoints());
  if (!markers.value.length) return;
  const root = document.getElementById('map');
  const wrap = n => n - Math.floor(n);
  createApp({
    setup() {
      const width = ref(root.clientWidth), height = ref(root.clientHeight);
      const x = ref(markers.value[0][0]), y = ref(markers.value[0][1]), zoom = ref(16);
      const errors = ref(new Set());
      const tick = ref(Math.floor(Date.now() / 1000));
      let timer = null;
      function syncClock() {
        if (timer !== null) clearInterval(timer);
        timer = null;
        if (!isDemo() || document.hidden) return;
        const advance = () => { tick.value = Math.floor(Date.now() / 1000); };
        advance();
        timer = setInterval(advance, 1000);
      }
      const observer = new ResizeObserver(() => {
        width.value = root.clientWidth;
        height.value = root.clientHeight;
      });
      function memberOffset([, , , range, period], z) {
        const phase = (tick.value % period) / period;
        return range * (1 - 4 * Math.abs(phase - .5)) * 2 ** (z - 16);
      }
      function reset() {
        if (!markers.value.length) return;
        [x.value, y.value] = markers.value[0];
        zoom.value = 16;
      }
      function locateMe() {
        reset();
        x.value += memberOffset(members[0], 16) / (256 * 2 ** 16);
      }
      function onPointsChanged() {
        markers.value = readPoints();
        syncClock();
        reset();
      }
      onMounted(() => {
        observer.observe(root);
        document.addEventListener('visibilitychange', syncClock);
        syncClock();
        window.addEventListener('hashchange', onPointsChanged);
      });
      onUnmounted(() => {
        observer.disconnect();
        if (timer !== null) clearInterval(timer);
        document.removeEventListener('visibilitychange', syncClock);
        window.removeEventListener('hashchange', onPointsChanged);
      });
      let drag = null;
      function notifyPick(type) {
        const bridge = window.uni?.webView ?? window.uni;
        if (!bridge?.postMessage) return;
        const latitude = Math.atan(Math.sinh(Math.PI * (1 - 2 * y.value))) * 180 / Math.PI;
        bridge.postMessage({data:{type, latitude, longitude:x.value * 360 - 180}});
      }
      function begin(e) {
        if (!e.isPrimary || e.target.closest('button')) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag = {x:x.value, y:y.value, left:e.clientX, top:e.clientY, moved:false};
      }
      function move(e) {
        if (!drag || !e.isPrimary) return;
        if (!drag.moved && Math.hypot(drag.left - e.clientX, drag.top - e.clientY) < 4) return;
        if (!drag.moved && isPicker()) notifyPick('moving');
        drag.moved = true;
        const size = 256 * 2 ** zoom.value;
        x.value = wrap(drag.x + (drag.left - e.clientX) / size);
        y.value = Math.max(0, Math.min(1, drag.y + (drag.top - e.clientY) / size));
      }
      function end(e) {
        if (!drag || !e.isPrimary) return;
        if (isPicker()) {
          if (!drag.moved && e.type === 'pointerup') {
            const size = 256 * 2 ** zoom.value;
            x.value = wrap(drag.x + (e.clientX - width.value / 2) / size);
            y.value = Math.max(0, Math.min(1, drag.y + (e.clientY - height.value / 2) / size));
          }
          if (drag.moved || e.type === 'pointerup') notifyPick('point');
        }
        drag = null;
      }
      const changeZoom = delta => {
        zoom.value = Math.max(4, Math.min(18, zoom.value + delta));
        errors.value.clear();
      };
      return () => {
        const points = markers.value;
        if (!points.length) return null;
        const z = zoom.value, count = 2 ** z, size = count * 256;
        const left = Math.round(x.value * size - width.value / 2);
        const top = Math.round(y.value * size - height.value / 2);
        const tiles = [];
        let failed = false;
        for (let row = Math.max(0, Math.floor(top / 256)); row < count && row * 256 < top + height.value; row++) {
          for (let col = Math.floor(left / 256); col * 256 < left + width.value; col++) {
            const tx = ((col % count) + count) % count;
            const host = 1 + (tx + row) % 4;
            const src = 'https://webrd0' + host + '.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=' + tx + '&y=' + row + '&z=' + z;
            if (errors.value.has(src)) failed = true;
            tiles.push(h('img', { key: src, src, alt: '', draggable: false,
              style: { left: col * 256 - left + 'px', top: row * 256 - top + 'px' },
              onError: () => errors.value.add(src), onLoad: () => errors.value.delete(src) }));
          }
        }
        const pins = points.map(([px, py], i) => {
          const style = {
            left: Math.round((px + Math.round(x.value - px)) * size - left) + 'px',
            top: Math.round(py * size - top) + 'px'
          };
          if (isPicker() || (!isDemo() && points.length === 1)) {
            const position = isPicker() ? {left:'50%',top:'50%'} : style;
            return h('span', {class:'spot', key:i, style:position},
              h('img', {src:'pin.svg', alt:'', style:{width:'34px',height:'44px'}}));
          }
          if (!isDemo()) return h('span', {class:'pin', key:i, style}, h('b', '●'));
          const [avatar, dx, dy] = members[i];
          const offset = memberOffset(members[i], z);
          const transform = 'translate3d(' + dx * offset + 'px,' + dy * offset + 'px,0)';
          return h('span', {class:'member', key:avatar, style}, h('div', {
            class:i === 0 ? 'motion me' : 'motion', style:{transform}
          }, h('img', {src:'../../images/bot-avatars/' + avatar + '.jpg', alt:String(i + 1)})));
        });
        return h('main', { class:isDemo() ? 'sharing' : isPicker() ? 'picking' : 'viewing', style: {position:'absolute',inset:'0'}, onPointerdown:begin, onPointermove:move,
          onPointerup:end, onPointercancel:end, onLostpointercapture:end }, [
          ...tiles, isPicker() ? h('div', {class:'halo'}) : null, ...pins,
          h('small', {class:'credit'}, '© 高德地图'),
          failed ? h('div', {class:'warning'}, navigator.language.startsWith('zh') ? '地图加载不完整，请刷新' : 'Map incomplete. Refresh to retry.') : null,
          isDemo() ? h('button', {class:'locate', onClick:locateMe,
            'aria-label':navigator.language.startsWith('zh') ? '回到我的位置' : 'My location'
          }, h('svg', {width:21, height:21, viewBox:'0 0 24 24', fill:'none', stroke:'currentColor', 'stroke-width':1.9}, [
            h('circle', {cx:12, cy:12, r:7.5}), h('circle', {cx:12, cy:12, r:2.5, fill:'currentColor'}),
            h('path', {d:'M12 1v4M12 19v4M1 12h4M19 12h4'})
          ])) : isPicker() ? null : h('div', {class:'controls'}, [
            h('button', {disabled:z >= 18, onClick:() => changeZoom(1)}, '+'),
            h('button', {disabled:z <= 4, onClick:() => changeZoom(-1)}, '−'),
            h('button', {onClick:reset}, '◎')
          ])
        ]);
      };
    }
  }).mount(root);
})();
