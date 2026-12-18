// Local Vue page. Only GCJ-02 numeric pairs are read from the fragment.
(() => {
  const { createApp, h, ref, onMounted, onUnmounted } = Vue;
  const readPoints = () => location.hash.slice(1).split(';').slice(0, 10)
    .filter(pair => /^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(pair))
    .map(pair => pair.split(',').map(Number))
    .filter(([lng, lat]) => Math.abs(lng) <= 180 && Math.abs(lat) <= 90)
    .map(([lng, lat]) => {
      const sin = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180);
      return [(lng + 180) / 360, .5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
    });
  const markers = ref(readPoints());
  if (!markers.value.length) return;
  const root = document.getElementById('map');
  const wrap = n => n - Math.floor(n);
  createApp({
    setup() {
      const width = ref(root.clientWidth), height = ref(root.clientHeight);
      const x = ref(markers.value[0][0]), y = ref(markers.value[0][1]), zoom = ref(16);
      const errors = ref(new Set());
      const observer = new ResizeObserver(() => {
        width.value = root.clientWidth;
        height.value = root.clientHeight;
      });
      function reset() {
        if (!markers.value.length) return;
        [x.value, y.value] = markers.value[0];
        zoom.value = 16;
      }
      function onPointsChanged() {
        markers.value = readPoints();
        reset();
      }
      onMounted(() => {
        observer.observe(root);
        window.addEventListener('hashchange', onPointsChanged);
      });
      onUnmounted(() => {
        observer.disconnect();
        window.removeEventListener('hashchange', onPointsChanged);
      });
      let drag = null;
      function begin(e) {
        if (!e.isPrimary || e.target.closest('button')) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag = [x.value, y.value, e.clientX, e.clientY];
      }
      function move(e) {
        if (!drag || !e.isPrimary) return;
        const size = 256 * 2 ** zoom.value;
        x.value = wrap(drag[0] - (e.clientX - drag[2]) / size);
        y.value = Math.max(0, Math.min(1, drag[1] - (e.clientY - drag[3]) / size));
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
        const pins = points.map(([px, py], i) => h('span', {
          class: 'pin', key: i,
          style: { left: Math.round((px + Math.round(x.value - px)) * size - left) + 'px',
            top: Math.round(py * size - top) + 'px' }
        }, h('b', points.length === 1 ? '●' : String.fromCharCode(65 + i))));
        return h('main', { style: {position:'absolute',inset:'0'}, onPointerdown:begin, onPointermove:move,
          onLostpointercapture: () => { drag = null; } }, [
          ...tiles, ...pins,
          h('small', {class:'credit'}, '© 高德地图'),
          failed ? h('div', {class:'warning'}, navigator.language.startsWith('zh') ? '地图加载不完整，请刷新' : 'Map incomplete. Refresh to retry.') : null,
          h('div', {class:'controls'}, [
            h('button', {disabled:z >= 18, onClick:() => changeZoom(1)}, '+'),
            h('button', {disabled:z <= 4, onClick:() => changeZoom(-1)}, '−'),
            h('button', {onClick:reset}, '◎')
          ])
        ]);
      };
    }
  }).mount(root);
})();
