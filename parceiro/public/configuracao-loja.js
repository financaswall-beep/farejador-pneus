// Resumo do parceiro, sessão pessoal de proprietário. Cada seção grava apenas
// seu endpoint. O catálogo e os nomes oficiais vêm do módulo comum de municípios.
window.partnerStoreSettings = function () {
  const areas = { loja: 'Endereço', atendimento: 'Atendimento', cobertura: 'Cobertura', horarios: 'Horários' };
  const lengths = { display_name: 200, address_street: 240, address_number: 40,
    address_neighborhood: 160, address_city: 160, address_complement: 240, cep: 20, maps_url: 600 };
  const days = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
  const text = input => String(input ?? '').trim();
  const display = n => n == null ? '' : String(n).replace('.', ',');
  const signature = data => JSON.stringify(data);
  const same = (a, b) => signature(a) === signature(b);
  const time = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  const empty = () => ({ part: 'loja', busy: false, ready: false, error: '', notice: '',
    address: {}, service: {}, cities: [], choice: '', previous: [], hours: [], legacy: '', status: '',
    hoursReady: false, closeWeek: false, unavailable: false, gpsReady: false, gpsStored: false });
  let version = 0, session, source = {}, draft = {};

  function project(part, payload) {
    const shop = payload?.loja;
    if (part === 'horarios') return { hours: payload?.hours, legacy_text: payload?.legacy_text, schema_ready: payload?.schema_ready };
    if (!shop) throw Error('invalid_response');
    if (part === 'loja') {
      if (Object.keys(lengths).some(key => !Object.hasOwn(shop, key))) throw Error('invalid_response');
      // Omitir opening_hours_text preserva inclusive horários editados por outra sessão.
      return Object.fromEntries(Object.keys(lengths).map(key => [key, text(shop[key])]));
    }
    if (part === 'atendimento') return {
      delivery: shop.faz_entrega, pickup: shop.tem_retirada, radius: display(shop.delivery_radius_km),
      lat: display(shop.latitude), lon: display(shop.longitude), clear: false,
    };
    if (!Array.isArray(payload.coverage)) throw Error('invalid_response');
    return payload.coverage.map(row => ({ municipio: row.municipio, city_wide: row.city_wide,
      neighborhoods: [...row.neighborhoods].sort() })).sort((a, b) => a.municipio.localeCompare(b.municipio));
  }
  function serviceBody(form) {
    const delivery = form.delivery, pickup = form.pickup;
    if (typeof delivery !== 'boolean' || typeof pickup !== 'boolean' || (!delivery && !pickup)) {
      throw Error('Escolha entrega, retirada ou as duas opções.');
    }
    const raw = text(form.radius), radius = Number(raw.replace(',', '.'));
    if (delivery && (!/^\d+(?:[.,]\d{1,2})?$/.test(raw) || !(radius > 0 && radius <= 9999.99))) {
      throw Error('Para entrega, informe um raio de 0,01 a 9.999,99 km com até duas casas decimais.');
    }
    const body = { faz_entrega: delivery, tem_retirada: pickup, delivery_radius_km: delivery ? radius : null };
    if (form.clear && !delivery) return { ...body, latitude: null, longitude: null };
    const a = text(form.lat), b = text(form.lon), old = source.atendimento;
    const changed = a !== old.lat || b !== old.lon;
    if (!delivery && !changed) return body;
    const latitude = Number(a.replace(',', '.')), longitude = Number(b.replace(',', '.'));
    const coord = /^-?\d+(?:[.,]\d{1,6})?$/;
    if (!coord.test(a) || !coord.test(b) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      throw Error('Confira latitude (−90 a 90) e longitude (−180 a 180). Use até seis casas decimais.');
    }
    return changed ? { ...body, latitude, longitude } : body;
  }
  function week(control) {
    const checked = control.hours.filter(row => row.enabled);
    if (!checked.length && !control.closeWeek) throw Error('Marque os dias de atendimento ou confirme o fechamento da semana inteira.');
    return { hours: checked.map(({ day, opens_at, closes_at }) => {
      if (!time(opens_at) || !time(closes_at) || closes_at <= opens_at) {
        throw Error(days[day] + ' precisa de abertura e fechamento válidos, com fechamento depois da abertura.');
      }
      return { day, opens_at, closes_at };
    }).sort((a, b) => a.day - b.day) };
  }
  function rest(state, part) {
    if (part === 'loja') return state.address;
    if (part === 'atendimento') return state.service;
    if (part === 'cobertura') return state.cities;
    return [state.hours, state.closeWeek];
  }
  return {
    shop: empty(), shopParts: Object.entries(areas),
    init() {
      for (const field of ['panelPartnerToken', 'panelPartnerSlug', 'adminAuthenticated', 'currentPage', 'panelWorkplace?.role']) {
        this.$watch(field, () => this.shopDismiss(true));
      }
    },
    destroy() { this.shopDismiss(true); },
    shopAllowed() {
      return this.adminAuthenticated && this.currentPage === 'resumo' && this.isPartnerPanel()
        && this.panelWorkplace?.role === 'owner' && !!this.panelPartnerToken && !!this.panelPartnerSlug;
    },
    shopCurrent(ticket) {
      return this.shopAllowed() && ticket === version && session?.slug === this.panelPartnerSlug
        && session?.token === this.panelPartnerToken;
    },
    shopDismiss(force = false) {
      if (!force) {
        if (this.shop.busy) return;
        if (this.shop.ready && Object.keys(draft).some(part => draft[part] !== signature(rest(this.shop, part)))
            && !window.confirm('Descartar as alterações ainda não salvas nesta loja?')) return;
      }
      version++;
      session = null;
      source = {}; draft = {};
      this.shop = empty();
      this.$refs.shopDialog?.close();
    },
    shopTab(part) {
      if (this.shop.busy || !Object.hasOwn(areas, part)) return;
      this.shop.part = part;
      this.shop.error = this.shop.notice = '';
    },
    shopBind(part, payload) {
      const state = this.shop, raw = source[part] = project(part, payload);
      if (part === 'loja') {
        state.address = { ...raw, address_city: this.municipalityDisplayName(raw.address_city) };
      } else if (part === 'atendimento') {
        state.service = { ...raw };
        state.gpsStored = Boolean(raw.lat || raw.lon);
        state.gpsReady = Object.hasOwn(payload.loja, 'latitude') && Object.hasOwn(payload.loja, 'longitude');
      } else if (part === 'cobertura') {
        state.previous = raw.map(row => ({ ...row, city: this.municipalityDisplayName(row.municipio),
          locked: row.city_wide !== true || row.neighborhoods.length > 0 }));
        state.cities = state.previous.map(row => row.city);
        // A API substitui a lista de municípios. Cidades com bairros precisam
        // manter a chave canônica original, ou seriam recriadas como cidade inteira.
        state.unavailable = new Set(state.cities).size !== state.cities.length || state.previous.some(row =>
          !this.networkMunicipalities.includes(row.city) || (row.locked && row.municipio !== this.municipalityKey(row.city)));
        state.choice = '';
      } else {
        state.hoursReady = raw.schema_ready === true && (raw.hours === null || Array.isArray(raw.hours));
        state.status = payload?.status?.text || '';
        state.legacy = raw.hours === null ? raw.legacy_text || '' : '';
        state.closeWeek = false;
        state.hours = [1, 2, 3, 4, 5, 6, 0].map(day => {
          const row = Array.isArray(raw.hours) && raw.hours.find(period => period.day === day);
          return { day, label: days[day], enabled: !!row, opens_at: row?.opens_at || '08:00',
            closes_at: row?.closes_at || (day === 6 ? '14:00' : '18:00') };
        });
      }
      draft[part] = signature(rest(state, part));
    },
    async shopShow() {
      if (!this.shopAllowed() || this.shop.busy) return;
      const ticket = ++version;
      session = { slug: this.panelPartnerSlug, token: this.panelPartnerToken };
      const state = this.shop;
      state.busy = true;
      state.error = state.notice = '';
      if (!this.$refs.shopDialog.open) this.$refs.shopDialog.showModal();
      try {
        const [cfg, schedule] = await Promise.allSettled([
          this.partnerApiGet('configuracoes'), this.partnerApiGet('configuracoes/horarios'),
          this.networkMunicipalities.length ? null : this.loadNetworkMunicipalities(),
        ]);
        if (!this.shopCurrent(ticket)) return;
        if (cfg.status !== 'fulfilled' || !cfg.value?.loja) throw Error('invalid_response');
        for (const part of ['loja', 'atendimento', 'cobertura']) this.shopBind(part, cfg.value);
        this.shopBind('horarios', schedule.status === 'fulfilled' ? schedule.value : null);
        state.ready = true;
      } catch (_) {
        if (this.shopCurrent(ticket)) state.error = 'Não foi possível consultar esta unidade. Tente novamente.';
      } finally { if (this.shopCurrent(ticket)) state.busy = false; }
    },
    shopCoverage(city) { return this.shop.previous.find(row => row.city === city); },
    shopAddCity() {
      const state = this.shop;
      if (!state.busy && !state.unavailable && this.availableNetworkMunicipalities(state.cities).includes(state.choice)) {
        state.cities.push(state.choice);
        state.choice = '';
      }
    },
    shopRemoveCity(city) {
      if (!this.shop.busy && !this.shop.unavailable && !this.shopCoverage(city)?.locked) this.removeMunicipality('shop.cities', city);
    },
    shopCopyMonday() {
      const [monday] = this.shop.hours;
      if (!monday?.enabled || this.shop.busy) return;
      this.shop.hours.slice(1, 5).forEach(row => Object.assign(row, {
        enabled: true, opens_at: monday.opens_at, closes_at: monday.closes_at,
      }));
    },
    shopPayload(part) {
      const state = this.shop;
      if (part === 'atendimento') {
        if (!state.gpsReady && state.service.delivery) throw Error('Aguarde a atualização das coordenadas para configurar entregas.');
        return serviceBody(state.service);
      }
      if (part === 'horarios') {
        if (!state.hoursReady) throw Error('Os horários não estão disponíveis. Reabra a configuração.');
        return week(state);
      }
      if (part === 'cobertura') {
        if (!state.cities.length) throw Error('Inclua pelo menos uma cidade atendida.');
        if (state.unavailable || state.cities.some(city => !this.networkMunicipalities.includes(city))
          || state.previous.some(row => row.locked && !state.cities.includes(row.city))) {
          throw Error('A cobertura existente precisa ser preservada. Confira os municípios com a Matriz.');
        }
        return { municipios: [...state.cities], expected_coverage: source.cobertura };
      }
      const body = project('loja', { loja: state.address });
      if (!body.display_name || !body.address_street || !body.address_number || !body.address_neighborhood
        || !this.networkMunicipalities.includes(body.address_city)) throw Error('Informe nome da loja, rua, número, bairro e cidade oficial.');
      if (Object.keys(lengths).some(key => body[key].length > lengths[key])) throw Error('Há um campo longo demais no endereço.');
      if (body.cep && body.cep !== source.loja.cep && !/^\d{5}-?\d{3}$/.test(body.cep)) throw Error('Use um CEP com oito números.');
      if (body.maps_url && body.maps_url !== source.loja.maps_url && !/^https?:\/\/[^\s/]+/i.test(body.maps_url)) {
        throw Error('Informe um endereço de mapa com http ou https.');
      }
      return body;
    },
    shopVerified(part, body, result) {
      if (part === 'loja') return !!result?.loja?.address_confirmed_at
        && same(project(part, result), project(part, { loja: body }));
      if (part === 'atendimento') {
        const current = result?.loja;
        return Object.entries(body).every(([key, value]) => current?.[key] === value)
          && (Object.hasOwn(body, 'latitude') || (display(current.latitude) === source.atendimento.lat
            && display(current.longitude) === source.atendimento.lon));
      }
      if (part === 'horarios') return result?.schema_ready && same(result.hours, body.hours);
      const rows = project('cobertura', result);
      const selected = body.municipios.map(name => this.municipalityKey(name)).sort();
      return same(rows.map(row => row.municipio).sort(), selected) && source.cobertura.every(before =>
        before.city_wide && !before.neighborhoods.length || rows.some(row => same(row, before)));
    },
    async shopSave() {
      const state = this.shop, part = state.part, ticket = version;
      if (!state.ready || !Object.hasOwn(areas, part) || state.busy || !this.shopCurrent(ticket)) return;
      state.error = state.notice = '';
      let body;
      try { body = this.shopPayload(part); } catch (e) { state.error = e.message; return; }
      const read = part === 'horarios' ? 'configuracoes/horarios' : 'configuracoes';
      state.busy = true;
      let sent = false;
      try {
        const latest = await this.partnerApiGet(read);
        if (!this.shopCurrent(ticket)) return;
        if (!same(project(part, latest), source[part])) {
          state.error = 'Esta seção mudou em outra sessão. Feche e reabra as configurações para revisar os dados.';
          return;
        }
        sent = true;
        const result = await this.partnerApiWrite('configuracoes/' + part, 'PUT', body);
        if (!this.shopCurrent(ticket)) return;
        if (part === 'horarios' ? !same(result?.hours, body.hours) : result?.updated !== true) throw Error('unconfirmed');
        const check = await this.partnerApiGet(read);
        if (!this.shopCurrent(ticket)) return;
        if (!this.shopVerified(part, body, check)) throw Error('unconfirmed');
        this.shopBind(part, check);
        if (part === 'loja') this.panelWorkplace.name = state.address.display_name;
        state.notice = areas[part] + ' · Alterações salvas nesta unidade.';
      } catch (error) {
        if (!this.shopCurrent(ticket)) return;
        if (error?.status === 409 && error?.code === 'coverage_changed') {
          state.error = 'A cobertura mudou em outra sessão. Feche e reabra as configurações para conferir as cidades e os bairros.';
          return;
        }
        state.error = error?.status === 403 ? 'Apenas o proprietário desta unidade pode alterar a configuração.'
          : error?.status === 400 ? 'A loja recusou os dados. Revise os campos desta seção.'
            : sent ? 'Não foi possível confirmar a gravação. Feche e reabra esta unidade antes de tentar de novo.'
              : 'Não foi possível conferir os dados atuais. Nenhuma alteração foi enviada.';
      } finally { if (this.shopCurrent(ticket)) state.busy = false; }
    },
  };
};
