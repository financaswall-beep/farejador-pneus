// Avisos da unidade. O stream usa um ticket descartável e só sinaliza que a
// fila mudou. Cada leitura e upload exige a sessão do próprio parceiro.
window.partnerStoreAlerts = function () {
  let office, stream, poll, timer, blob, sound, known, request = 0;
  const valid = app => office && app.adminAuthenticated && office === app.panelWorkplace
    && office.slug === app.panelPartnerSlug && app.panelPageEnabled('avisos-loja');
  async function compress(file) {
    const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
    try {
      const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      return await new Promise((resolve, reject) => canvas.toBlob(
        value => value ? resolve(value) : reject(Error('invalid_image')), 'image/jpeg', 0.8));
    } finally { image.close(); }
  }
  return {
    photoQueue: [], loadingPhotos: false, photoError: '', uploadNotice: '', uploadError: '',
    preparing: false, sending: false, previewId: '', previewUrl: '', now: Date.now(),
    init() {
      office = this.panelWorkplace;
      if (!valid(this)) return;
      poll = setInterval(() => { if (!this.loadingPhotos && !this.sending) void this.reloadPhotos(); }, 25000);
      if (window.EventSource) void this.listenPhotos();
      return this.reloadPhotos();
    },
    destroy() {
      request++;
      clearInterval(poll);
      clearInterval(timer);
      stream?.close();
      sound?.pause();
      this.clearPhoto();
      this.photoQueue = [];
      this.menuBadges['avisos-loja'] = null;
      office = null;
    },
    async listenPhotos() {
      try {
        const res = await this.partnerApiFetch('photo-requests/stream-ticket', { method: 'POST' });
        const { ticket } = await res.json();
        if (!valid(this) || !ticket) return;
        stream = new EventSource(this.partnerApiResourceUrl('photo-requests/stream')
          + '?ticket=' + encodeURIComponent(ticket));
        stream.onmessage = event => {
          try {
            if (valid(this) && !this.sending && JSON.parse(event.data).kind === 'photo_request') void this.reloadPhotos();
          } catch { /* a consulta periódica segue ativa */ }
        };
        stream.onerror = () => stream.close(); // não reconectar com ticket consumido
      } catch { /* se o canal cair, a consulta autenticada permanece */ }
    },
    countPhotos() {
      this.now = Date.now();
      const pending = this.photoQueue.filter(row => row.status === 'pending' && this.remaining(row)).length;
      this.menuBadges['avisos-loja'] = pending || null;
      if (pending && !timer) timer = setInterval(() => this.countPhotos(), 1000);
      if (!pending && timer) { clearInterval(timer); timer = null; }
    },
    async reloadPhotos() {
      if (!valid(this) || this.sending) return;
      const seq = ++request;
      this.loadingPhotos = true;
      try {
        const data = await this.partnerApiGet('photo-requests');
        if (!valid(this) || seq !== request) return;
        if (!Array.isArray(data?.photo_requests)) throw Error('invalid_response');
        this.photoQueue = data.photo_requests;
        this.photoError = '';
        this.countPhotos();
        const ids = this.photoQueue.filter(row => row.status === 'pending' && this.remaining(row)).map(row => row.id);
        if (known && ids.some(id => !known.has(id)) && window.Audio) {
          sound ||= new Audio('/parceiro/' + encodeURIComponent(office.slug) + '/assets/som-pedido-novo.mp3');
          void sound.play().catch(() => {}); // o alerta visual independe da liberação de áudio
        }
        known = new Set(ids);
        if (this.previewId && !this.photoQueue.some(row => row.id === this.previewId && this.acceptsPhoto(row))) {
          this.clearPhoto();
          this.uploadError = 'A solicitação não aceita mais fotos.';
        }
        this.$nextTick(() => lucide.createIcons());
      } catch {
        if (!valid(this) || seq !== request) return;
        this.photoQueue = [];
        this.clearPhoto();
        this.countPhotos();
        this.photoError = 'Não foi possível consultar as solicitações. Atualize a fila.';
      } finally {
        if (seq === request) this.loadingPhotos = false;
      }
    },
    remaining(row) { return Math.max(0, Math.ceil((Date.parse(row.expires_at) - this.now) / 1000)) || 0; },
    statusLabel(row) {
      if (row.status === 'pending') {
        const seconds = this.remaining(row);
        return seconds ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : 'Prazo encerrado';
      }
      return ({ sent: 'Enviada', answered: 'Recebida pela loja', cancelled: 'Cancelado' })[row.status] || 'Prazo encerrado';
    },
    acceptsPhoto(row) {
      return Number(row.photo_count || 0) < 3 && (['answered', 'sent', 'expired'].includes(row.status)
        || (row.status === 'pending' && this.remaining(row) > 0));
    },
    clearPhoto() {
      if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
      blob = null;
      this.previewUrl = this.previewId = '';
      if (office) office.preparingPhoto = false;
    },
    async choosePhoto(row, input) {
      const file = input.files?.[0];
      input.value = '';
      if (!file || !valid(this) || !this.photoQueue.includes(row) || !this.acceptsPhoto(row)
        || this.sending || this.preparing || this.previewId) return;
      this.uploadNotice = this.uploadError = '';
      office.preparingPhoto = this.preparing = true;
      try {
        const result = await compress(file);
        if (!valid(this) || !this.photoQueue.some(item => item.id === row.id && this.acceptsPhoto(item))) return;
        blob = result;
        this.previewId = row.id;
        this.previewUrl = URL.createObjectURL(result);
      } catch {
        if (valid(this)) this.uploadError = 'Não foi possível abrir a foto. Escolha outra imagem.';
      } finally {
        this.preparing = false;
        if (office) office.preparingPhoto = !!this.previewId;
      }
    },
    async sendPhoto(row) {
      if (!valid(this) || !this.photoQueue.includes(row) || !this.acceptsPhoto(row)
        || this.sending || this.preparing || !blob || this.previewId !== row.id) return;
      this.sending = true;
      request++; // descarta leituras iniciadas antes da confirmação
      this.uploadNotice = this.uploadError = '';
      try {
        const response = await this.partnerApiFetch('photo-requests/' + row.id + '/photo', {
          method: 'POST', body: blob, headers: { 'Content-Type': 'image/jpeg' },
        });
        const data = await response.json();
        if (valid(this)) {
          if (data.attached === true) this.uploadNotice = 'Foto recebida para envio ao cliente.';
          else this.uploadError = 'O pedido já foi atendido ou não aceita mais fotos.';
        }
      } catch (error) {
        if (valid(this)) this.uploadError = error.code === 'rate_limited'
          ? 'Limite de envios atingido. Aguarde alguns minutos.'
          : 'Envio sem confirmação. Confira quantas fotos constam na fila antes de enviar outra.';
      } finally {
        this.clearPhoto();
        this.sending = false;
        if (valid(this)) await this.reloadPhotos();
      }
    },
  };
};
