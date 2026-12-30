/**
 * LORDFILM ONLINE HQ v3 — онлайн-просмотр фильмов и сериалов в Lampa (LordFilm / cdnvideohub)
 * =========================================================================================
 * Заменяет lordfilm_online.js: ставьте что-то одно (защита от двойной загрузки общая).
 *
 * Что исправлено в v3 (декабрь 2026):
 *  1. Ссылка на поток. API cdnvideohub начал требовать токен: ответ /playlist теперь
 *     содержит поле vt, а запрос /player/sv/video/<vkId> должен идти с параметрами
 *     vt=<токен>&vp=<подпись>. Формула подписи восстановлена по коду официального
 *     плеера player.cdnvideohub.com/s2/stable/video-player.umd.js:
 *         vp = '1.' + sha256hex(SECRET + '|' + vt + '|' + vkId).slice(0, 16)
 *     Без них API отвечает {"error":"forbidden"} и плагин не мог получить ни одного
 *     потока. Если запрос с токеном не прошёл — одна повторная попытка без параметров
 *     (на случай, когда endpoint их не требует).
 *  2. Зеркало для запасного поиска (когда у карточки нет IMDb id): lordfilm-baza.info
 *     перестал отвечать, добавлено актуальное зеркало; шаблон ссылок расширен под новый
 *     формат URL (/12345 вместо /12345-name.html), KP id теперь добывается и из
 *     встраиваемого плеера (nextembed.ws/embed/kp/<id>).
 *
 * Из v2 (проверено живыми запросами к plapi.cdnvideohub.com и ffprobe потоков):
 *  1. Качество. mpegHighUrl на деле 720p, а плагин называл его «4K», и режим «Авто»
 *     выбирал 720p вместо 1080p. Теперь ключи честные и числовые (2160p ... 144p).
 *     Это важно и для ядра: плеер Lampa сортирует качества через parseInt(ключ),
 *     а «4K» давало 4, «HLS» давало NaN. HLS берётся, только если mp4-потоков нет.
 *  2. Озвучки. Ключи таблицы весов не нормализовались так же, как имена, поэтому
 *     «voice studio», «red head sound» и прочие с пробелами никогда не совпадали.
 *     Отрицательный вес («Субтитры») больше не перекрывается нулём соседнего поля.
 *  3. Сериалы: одна озвучка на весь сезон с переключателем (запоминается),
 *     а не своя «лучшая» на каждой серии.
 *  4. Прогресс просмотра не зависит от озвучки (как в штатных онлайн-плагинах).
 *  5. IMDB id: запасной путь через Lampa.Api.sources.tmdb и таймаут, чтобы
 *     загрузка не зависала, если TMDB не ответил.
 *
 * Ссылки на поток привязаны к IP и живут около суток, поэтому при воспроизведении
 * запрашиваются заново. Токен vt выдаётся на ответ /playlist и используется для
 * всех запросов видео этой карточки. Правила: ES5, IIFE.
 */
(function () {
    'use strict';

    if (window.lordfilm_online_loaded) return;
    window.lordfilm_online_loaded = true;

    var Storage = Lampa.Storage;
    var Noty = Lampa.Noty;

    var KEY_BTN = 'lordfilm_button';        // кнопка на карточке
    var KEY_QUALITY = 'lordfilm_quality';   // предпочитаемое качество
    var KEY_VOICE = 'lordfilm_voice';       // последняя выбранная озвучка сериала

    var PLAPI = 'https://plapi.cdnvideohub.com/api/v1';
    var PUB = 157;                          // publisher id LordFilm

    // Зеркала LordFilm для запасного поиска (когда нет IMDb id): по порядку.
    var MIRRORS = ['https://lordfilm-baza.info', 'https://lordfilm26-kino66.lat'];

    // Секрет подписи vp из официального плеера cdnvideohub
    // (player.cdnvideohub.com/s2/stable/video-player.umd.js: массив Wl XOR 90).
    // Если API снова начнёт отвечать forbidden при рабочем vt — секрет могли сменить:
    // откройте плеер, найдите «Wl=[…]» и пересчитайте (каждый байт XOR 90) либо
    // возьмите готовую строку в https://gist.github.com/ — обновления плагина.
    var VP_SECRET = 'k7m2p9x4v8q1n6w3r5t8y2b4';

    // Порядок от лучшего к худшему. Реальные высоты сверены ffprobe:
    // FullHd 1920x800, High 1280x532, Medium 852x354, Low 640x266, Lowest 426x178.
    // Qhd/2k/4k в проверенных фильмах пустые, соответствие по соглашению OK.ru.
    var QUALITY_MAP = [
        ['mpeg4kUrl', '2160p'], ['mpeg2kUrl', '1440p'], ['mpegQhdUrl', '1440p'],
        ['mpegFullHdUrl', '1080p'], ['mpegHighUrl', '720p'], ['mpegMediumUrl', '480p'],
        ['mpegLowUrl', '360p'], ['mpegLowestUrl', '240p'], ['mpegTinyUrl', '144p']
    ];

    // Приоритеты озвучек — таблица из оригинального плеера LordFilm
    var VOICE_WEIGHTS_RAW = {
        'dragon money studio': 16, 'voice studio': 15, 'cvh production': 14,
        'soundmasters': 13, 'alexfilm': 12, 'дубляж': 10, 'red head sound': 9,
        'lostfilm': 8, 'hdrezka': 7, 'tvshows': 6, 'anistar': -1, 'субтитры': -2
    };
    var VOICE_WEIGHTS = {};

    // ------------------------------------------------------------------
    // Утилиты
    // ------------------------------------------------------------------

    function flagOn(key, dft) {
        var v = Storage.get(key, dft);
        return !(v === false || v === 'false' || v === 0 || v === '0');
    }

    function norm(s) {
        return (s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '');
    }

    // ключи весов нормализуем так же, как имена озвучек
    Object.keys(VOICE_WEIGHTS_RAW).forEach(function (k) {
        VOICE_WEIGHTS[norm(k)] = VOICE_WEIGHTS_RAW[k];
    });

    function isSerialCard(card) {
        return Boolean(card.name || card.number_of_seasons || card.first_air_date);
    }

    function fileHash() {
        return Lampa.Utils.hash(Array.prototype.join.call(arguments, ':'));
    }

    /** Хэш прогресса: без озвучки, чтобы смена дубляжа не сбрасывала просмотр */
    function progressHash(card, season, episode) {
        var title = card.original_title || card.original_name || card.title || card.name || '';
        return Lampa.Utils.hash(season ? [season, episode, title].join('') : title);
    }

    function timelineFor(card, season, episode) {
        var hash = progressHash(card, season, episode);
        try {
            if (Lampa.Timeline.link) return Lampa.Timeline.view(hash, Lampa.Timeline.link(card, season, episode));
        } catch (e) { }
        return Lampa.Timeline.view(hash);
    }

    function request(url, dataType, call, error, post_data) {
        var net = new Lampa.Reguest();
        net.timeout(20000);
        net.silent(url, function (data) {
            call(data);
        }, function (a, c) {
            if (error) error((a && a.status ? a.status : '') + ' ' + (c || ''));
        }, post_data || false, { dataType: dataType });
        return net;
    }

    function getJson(url, call, error) { return request(url, 'json', call, error); }

    function getText(url, call, error, post_data) { return request(url, 'text', call, error, post_data); }

    /**
     * each с ограничением параллельности (ES5, без Promise).
     * worker(item, done) обязан вызвать done() ровно один раз; done рвёт
     * синхронную цепочку через setTimeout, чтобы не сложить стек.
     */
    function eachLimit(arr, limit, worker, done) {
        var i = 0, active = 0, finished = 0, called = false;
        function next() {
            if (finished >= arr.length) {
                if (!called) { called = true; done(); }
                return;
            }
            while (active < limit && i < arr.length) {
                (function (item) {
                    active++;
                    worker(item, function () {
                        active--; finished++;
                        setTimeout(next, 0);
                    });
                })(arr[i++]);
            }
        }
        if (!arr.length) return done();
        next();
    }

    // ------------------------------------------------------------------
    // SHA-256 -> hex (порт реализации из плеера cdnvideohub, сверено с эталоном)
    // ------------------------------------------------------------------

    var SHA256_K = [
        1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993,
        2453635748, 2870763221, 3624381080, 310598401, 607225278, 1426881987,
        1925078388, 2162078206, 2614888103, 3248222580, 3835390401, 4022224774,
        264347078, 604807628, 770255983, 1249150122, 1555081692, 1996064986,
        2554220882, 2821834349, 2952996808, 3210313671, 3336571891, 3584528711,
        113926993, 338241895, 666307205, 773529912, 1294757372, 1396182291,
        1695183700, 1986661051, 2177026350, 2456956037, 2730485921, 2820302411,
        3259730800, 3345764771, 3516065817, 3600352804, 4094571909, 275423344,
        430227734, 506948616, 659060556, 883997877, 958139571, 1322822218,
        1537002063, 1747873779, 1955562222, 2024104815, 2227730452, 2361852424,
        2428436474, 2756734187, 3204031479, 3329325298
    ];

    function utf8Bytes(str) {
        var out = [], i, c;
        for (i = 0; i < str.length; i++) {
            c = str.charCodeAt(i);
            if (c < 0x80) out.push(c);
            else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
            else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
                c = 0x10000 + ((c - 0xD800) << 10) + (str.charCodeAt(++i) - 0xDC00);
                out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
            } else out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        }
        return out;
    }

    function sha256Hex(str) {
        var bytes = utf8Bytes(str);
        var bitLen = 8 * bytes.length;
        var total = 64 * Math.ceil((bytes.length + 9) / 64);
        var buf = [], i, j;
        for (i = 0; i < total; i++) buf.push(0);
        for (i = 0; i < bytes.length; i++) buf[i] = bytes[i];
        buf[bytes.length] = 128;
        buf[total - 8] = (Math.floor(bitLen / 4294967296) >>> 24) & 255;
        buf[total - 7] = (Math.floor(bitLen / 4294967296) >>> 16) & 255;
        buf[total - 6] = (Math.floor(bitLen / 4294967296) >>> 8) & 255;
        buf[total - 5] = Math.floor(bitLen / 4294967296) & 255;
        buf[total - 4] = (bitLen >>> 24) & 255;
        buf[total - 3] = (bitLen >>> 16) & 255;
        buf[total - 2] = (bitLen >>> 8) & 255;
        buf[total - 1] = bitLen & 255;

        var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
        var w = new Array(64);

        for (var block = 0; block < total; block += 64) {
            for (j = 0; j < 16; j++) {
                var o = block + 4 * j;
                w[j] = (((buf[o] << 24) | (buf[o + 1] << 16) | (buf[o + 2] << 8) | buf[o + 3]) >>> 0);
            }
            for (j = 16; j < 64; j++) {
                var x = w[j - 15], y2 = w[j - 2];
                var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
                var s1 = ((y2 >>> 17) | (y2 << 15)) ^ ((y2 >>> 19) | (y2 << 13)) ^ (y2 >>> 10);
                w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
            }
            var a = h[0], b = h[1], c = h[2], d = h[3];
            var e = h[4], f = h[5], g = h[6], hh = h[7];
            for (j = 0; j < 64; j++) {
                var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
                var ch = (e & f) ^ (~e & g);
                var t1 = (hh + S1 + ch + SHA256_K[j] + w[j]) >>> 0;
                var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
                var maj = (a & b) ^ (a & c) ^ (b & c);
                var t2 = (S0 + maj) >>> 0;
                hh = g; g = f; f = e; e = (d + t1) >>> 0;
                d = c; c = b; b = a; a = (t1 + t2) >>> 0;
            }
            h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
            h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
            h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
            h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
        }

        var out = '';
        for (i = 0; i < 8; i++) {
            var hex = h[i].toString(16);
            while (hex.length < 8) hex = '0' + hex;
            out += hex;
        }
        return out;
    }

    // ------------------------------------------------------------------
    // API LordFilm/cdnvideohub
    // ------------------------------------------------------------------

    function playlistUrlImdb(imdb) {
        return PLAPI + '/player/sv/playlist?pub=' + PUB + '&id=' + encodeURIComponent(imdb) + '&aggr=imdb';
    }

    function playlistUrlKp(kp, pub) {
        return PLAPI + '/player/sv/playlist?pub=' + (pub || PUB) + '&id=' + encodeURIComponent(kp) + '&aggr=kp';
    }

    /**
     * URL видео. API теперь требует подпись: vt — токен из ответа /playlist,
     * vp = '1.' + sha256hex(SECRET|vt|vkId).slice(0,16) — формула официального
     * плеера cdnvideohub. Без vt возвращается старый (безтокенный) URL.
     */
    function videoUrl(vkId, vt) {
        var url = PLAPI + '/player/sv/video/' + encodeURIComponent(vkId);
        if (vt) {
            url += '?vt=' + encodeURIComponent(vt) +
                   '&vp=1.' + sha256Hex(VP_SECRET + '|' + vt + '|' + vkId).slice(0, 16);
        }
        return url;
    }

    /**
     * sources из /player/sv/video -> карта качеств Lampa вида {'1080p': url}.
     * Ключи числовые: ядро сортирует их через parseInt. HLS добавляется только
     * когда прямых mp4-потоков нет.
     */
    function sourcesToQuality(src) {
        var q = {};
        if (!src) return q;
        QUALITY_MAP.forEach(function (pair) {
            if (src[pair[0]] && !q[pair[1]]) q[pair[1]] = src[pair[0]];
        });
        if (!Object.keys(q).length && src.hlsUrl) q['HLS'] = src.hlsUrl;
        return q;
    }

    function qualityHeights(qualities) {
        return Object.keys(qualities || {}).map(function (k) { return parseInt(k, 10); })
            .filter(function (h) { return h > 0; })
            .sort(function (a, b) { return b - a; });
    }

    /**
     * Выбор URL по предпочитаемому качеству.
     * pref: 'auto' (лучшее) или высота ('2160', '1080', '720', '480', '360').
     * Берём наибольшее качество не выше выбранного, иначе ближайшее выше.
     */
    function pickQuality(qualities, pref) {
        var heights = qualityHeights(qualities);
        var want = parseInt(pref, 10);
        var h;
        if (heights.length) {
            if (!want) h = heights[0];
            else {
                var below = heights.filter(function (x) { return x <= want; });
                h = below.length ? below[0] : heights[heights.length - 1];
            }
            return { name: h + 'p', url: qualities[h + 'p'] };
        }
        for (var k in qualities) {
            if (qualities[k]) return { name: k, url: qualities[k] };
        }
        return null;
    }

    function bestQualityLabel(qualities) {
        var heights = qualityHeights(qualities);
        return heights.length ? heights[0] + 'p' : '';
    }

    /**
     * Свежая ссылка на поток: call(qualities, pick), pick может быть null.
     * vt — токен из плейлиста (может отсутствовать). Сначала запрос с подписью;
     * если не прошёл — повторная попытка без параметров.
     * Возвращает объект с clear() для отмены (совместим с track()).
     */
    function fetchVideo(vkId, vt, call, error) {
        var nets = [];
        function fail(err) {
            if (error) error(err);
        }
        function attempt(useToken, onErr) {
            var net = getJson(videoUrl(vkId, useToken ? vt : ''), function (data) {
                var qualities = sourcesToQuality(data && data.sources);
                call(qualities, pickQuality(qualities, Storage.get(KEY_QUALITY, 'auto')));
            }, onErr);
            nets.push(net);
        }
        if (vt) {
            attempt(true, function (e1) {
                attempt(false, function (e2) { fail(e2 || e1); });
            });
        } else {
            attempt(false, fail);
        }
        return {
            clear: function () {
                nets.forEach(function (n) { try { n.clear(); } catch (e) { } });
            }
        };
    }

    // ---- озвучки ----

    /** Вес одного имени озвучки: число, либо null если имя не из таблицы */
    function voiceWeight(name) {
        var n = norm(name);
        if (!n) return null;
        if (VOICE_WEIGHTS[n] !== undefined) return VOICE_WEIGHTS[n];
        for (var k in VOICE_WEIGHTS) {
            if (n.indexOf(k) === 0) return VOICE_WEIGHTS[k];
        }
        return null;
    }

    /** Вес варианта: субтитры штрафуются, иначе берётся лучший известный вес */
    function itemWeight(item) {
        var ws = [voiceWeight(item.voiceStudio), voiceWeight(item.voiceType)]
            .filter(function (w) { return w !== null; });
        if (!ws.length) return 0;
        var neg = ws.filter(function (w) { return w < 0; });
        if (neg.length) return Math.min.apply(null, neg);
        return Math.max.apply(null, ws);
    }

    function bestVoice(items) {
        var best = null, bw = -Infinity;
        (items || []).forEach(function (it) {
            var w = itemWeight(it);
            if (w > bw) { bw = w; best = it; }
        });
        return best;
    }

    function voiceLabel(item) {
        var parts = [];
        if (item.voiceStudio) parts.push(item.voiceStudio);
        if (item.voiceType && norm(item.voiceType) != norm(item.voiceStudio)) parts.push(item.voiceType);
        return parts.join(' / ') || item.voiceType || 'Озвучка';
    }

    function voiceKey(item) { return norm(voiceLabel(item)); }

    /**
     * Плоский список серий -> сезоны.
     * [{season, episodes: [{episode, variants}], voices: [{key, label, count, weight}]}]
     */
    function groupSeasons(items) {
        var smap = {};
        (items || []).forEach(function (it) {
            var s = it.season || 1, e = it.episode || 1;
            if (!smap[s]) smap[s] = {};
            if (!smap[s][e]) smap[s][e] = [];
            smap[s][e].push(it);
        });
        var seasons = Object.keys(smap).map(function (s) {
            var vmap = {};
            var episodes = Object.keys(smap[s]).map(function (e) {
                var variants = smap[s][e];
                variants.forEach(function (v) {
                    var key = voiceKey(v);
                    if (!vmap[key]) vmap[key] = { key: key, label: voiceLabel(v), count: 0, weight: itemWeight(v) };
                    vmap[key].count++;
                });
                return { episode: parseInt(e, 10), variants: variants };
            });
            episodes.sort(function (a, b) { return a.episode - b.episode; });
            var voices = Object.keys(vmap).map(function (k) { return vmap[k]; });
            voices.sort(function (a, b) { return b.weight - a.weight || b.count - a.count; });
            return { season: parseInt(s, 10), episodes: episodes, voices: voices };
        });
        seasons.sort(function (a, b) { return a.season - b.season; });
        return seasons;
    }

    /**
     * Озвучка сезона по умолчанию: сохранённая, если она есть в сезоне,
     * иначе самая весомая из тех, что покрывают почти все серии.
     */
    function defaultVoice(season, savedKey) {
        var voices = season.voices;
        if (!voices.length) return '';
        if (savedKey) {
            for (var i = 0; i < voices.length; i++) {
                if (voices[i].key == savedKey) return savedKey;
            }
        }
        var max = 0;
        voices.forEach(function (v) { if (v.count > max) max = v.count; });
        for (var j = 0; j < voices.length; j++) {
            if (voices[j].count >= max * 0.8) return voices[j].key;
        }
        return voices[0].key;
    }

    /** Вариант серии для озвучки, иначе лучший доступный */
    function variantFor(ep, key) {
        for (var i = 0; i < ep.variants.length; i++) {
            if (voiceKey(ep.variants[i]) == key) return ep.variants[i];
        }
        return bestVoice(ep.variants);
    }

    // ------------------------------------------------------------------
    // Резолв ID карточки: IMDB -> TMDB external_ids -> поиск на зеркале (KP id)
    // ------------------------------------------------------------------

    function cleanImdb(id) { return String(id || '').replace(/^tt0*/, ''); }

    /** Внешний IMDB id у ядра Lampa; call вызывается ровно один раз */
    function fetchImdbFromTmdb(card, call) {
        var finished = false;
        function finish(id) {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            call(cleanImdb(id));
        }
        var timer = setTimeout(function () { finish(''); }, 8000);

        var params = { type: isSerialCard(card) ? 'tv' : 'movie', id: card.id };
        var src = (Lampa.TMDB && Lampa.TMDB.external_imdb_id) ? Lampa.TMDB :
            (Lampa.Api && Lampa.Api.sources && Lampa.Api.sources.tmdb && Lampa.Api.sources.tmdb.external_imdb_id) ?
            Lampa.Api.sources.tmdb : null;
        if (!src) return finish('');
        try {
            src.external_imdb_id(params, function (id) { finish(id); });
        } catch (e) { finish(''); }
    }

    function decodeEntities(s) {
        return String(s).replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#(\d+);/g, function (_, c) {
            return String.fromCharCode(parseInt(c, 10));
        });
    }

    function extractPageLinks(html, mirrorBase) {
        // DLE-ссылки двух форматов: /12345-name.html и новый /12345
        var out = [], re = /href="((?:https?:\/\/[^"]+)?\/\d+(?:-[^"#?]*)?(?:\.html)?)(?=["?#])/gi, m;
        while ((m = re.exec(html)) && out.length < 5) {
            var u = m[1];
            if (u.charAt(0) == '/') u = (mirrorBase || MIRRORS[0]) + u;
            if (out.indexOf(u) == -1) out.push(u);
        }
        return out;
    }

    /** KP id и publisher id со страницы фильма (любой из известных способов) */
    function extractKpId(page) {
        var kp = (/(?:data-title-id|data-kp-id)="(\d+)"/.exec(page) || [])[1] ||
                 (/nextembed\.ws\/embed\/kp\/(\d+)/.exec(page) || [])[1] ||
                 (/embed\.cdnv?ideohub[^"]*id=(\d+)/.exec(page) || [])[1];
        var pub = (/data-publisher-id="(\d+)"/.exec(page) || [])[1];
        return { kp: kp, pub: pub };
    }

    /** Запасной путь без IMDB id. Зеркало может быть недоступно, тогда error. */
    function mirrorFallback(card, call, error, networks) {
        var attempts = [];
        [card.title, card.name, card.original_title, card.original_name].forEach(function (t) {
            if (t && attempts.map(norm).indexOf(norm(t)) == -1) attempts.push(t);
        });
        if (!attempts.length) return error && error('нет названия для поиска');

        var want = [card.title, card.name, card.original_title, card.original_name].map(norm).filter(Boolean);

        function tryPages(links, i, ok, fail) {
            if (i >= links.length) return fail();
            var net = getText(links[i], function (page) {
                var ids = extractKpId(page);
                var og = (/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(page) || [])[1];
                if (ids.kp && (!og || want.indexOf(norm(decodeEntities(og))) != -1)) return ok(ids.kp, ids.pub);
                tryPages(links, i + 1, ok, fail);
            }, function () {
                tryPages(links, i + 1, ok, fail);
            });
            if (networks) networks.push(net);
        }

        // перебор: название × зеркало
        (function tryQuery(ai, mi) {
            if (ai >= attempts.length) return error && error('не найдено на зеркале');
            if (mi >= MIRRORS.length) return tryQuery(ai + 1, 0);
            var net = getText(MIRRORS[mi] + '/index.php?do=search', function (html) {
                tryPages(extractPageLinks(html, MIRRORS[mi]), 0, function (kp, pub) {
                    call({ url: playlistUrlKp(kp, pub), idKey: 'kp:' + kp });
                }, function () {
                    tryQuery(ai, mi + 1);
                });
            }, function () {
                tryQuery(ai, mi + 1);
            }, 'do=search&subaction=search&story=' + encodeURIComponent(attempts[ai]));
            if (networks) networks.push(net);
        })(0, 0);
    }

    /** call({url, idKey}) — готовый URL плейлиста и ключ карточки */
    function resolvePlaylist(card, call, error, networks) {
        function byImdb(id) {
            call({ url: playlistUrlImdb(id), idKey: 'imdb:' + id });
        }
        var imdb = cleanImdb(card.imdb_id || (card.external_ids && card.external_ids.imdb_id));
        if (imdb) return byImdb(imdb);

        if (card.source == 'tmdb' && card.id) {
            return fetchImdbFromTmdb(card, function (id) {
                if (id) byImdb(id);
                else mirrorFallback(card, call, error, networks);
            });
        }
        mirrorFallback(card, call, error, networks);
    }

    // ------------------------------------------------------------------
    // Элементы плеера
    // ------------------------------------------------------------------

    function buildElement(card, title, qualities, pick, season, episode) {
        var el = {
            title: title,
            url: pick.url,
            quality: qualities,
            timeline: timelineFor(card, season, episode),
            card: card,
            source: 'LordFilm'
        };
        if (season) {
            el.season = season;
            el.episode = episode;
        }
        return el;
    }

    // ------------------------------------------------------------------
    // Компонент «LordFilm» (экран со списком озвучек / сезонов / серий)
    // ------------------------------------------------------------------

    function component(object) {
        var self = this;
        var explorer = new Lampa.Explorer({ movie: object.movie, params: {} });
        var scroll = new Lampa.Scroll({ mask: true, over: true });
        var head = $('<div class="lordfilm-head" style="padding: 0 1em .5em; font-size: 1.1em; color: #fff; opacity: .7"></div>');
        var initialized = false;
        var destroyed = false;
        var last;
        var runId = 0;
        var state = { level: 'empty', playlist: null, seasons: [], season: null, voice: '', idKey: '', vt: '' };
        var networks = [];

        explorer.appendFiles(scroll.render(true));
        scroll.minus(explorer.render(true).find('.explorer__files-head'));
        explorer.appendHead(head);

        function setHead(text) { head.text(text); }

        function track(net) { if (!destroyed) networks.push(net); return net; }

        function cardTitle() { return object.movie.title || object.movie.name || ''; }

        function rowHtml(title, subtitle, ext) {
            return $(
                '<div class="torrent-file selector lordfilm-row">' +
                '  <div class="torrent-file__title">' + $('<div>').text(title).html() + (ext ? '<span class="exe">.' + ext + '</span>' : '') + '</div>' +
                '  <div class="torrent-file__size">' + $('<div>').text(subtitle || '').html() + '</div>' +
                '</div>'
            );
        }

        function addRow(title, subtitle, ext, onEnter) {
            var el = rowHtml(title, subtitle, ext);
            el.on('hover:enter', onEnter).on('hover:focus', function (e) { last = e.target; });
            scroll.append(el);
            return el;
        }

        function renderEmpty(text) {
            state.level = 'empty';
            scroll.clear();
            scroll.append($(
                '<div class="lordfilm-empty" style="padding: 2em; opacity: .6">' +
                $('<div>').text(text || 'На LordFilm это не нашлось.').html() +
                '</div>'
            ));
        }

        function fail(headText, text) {
            self.activity.loader(false);
            setHead(headText);
            renderEmpty(text);
            Lampa.Controller.toggle('content');
        }

        // --- воспроизведение ---

        function playCommon(element, playlist) {
            if (object.movie && object.movie.id) {
                try { Lampa.Favorite.add('history', object.movie, 100); } catch (e) { }
            }
            Lampa.Player.play(element);
            if (playlist && playlist.length > 1) Lampa.Player.playlist(playlist);
        }

        // --- фильм: список озвучек ---

        function renderVoices() {
            state.level = 'voices';
            scroll.clear();
            var items = state.playlist.items.slice().sort(function (a, b) {
                return itemWeight(b) - itemWeight(a);
            });
            var rows = items.map(function (item) {
                return addRow(voiceLabel(item), 'LordFilm · mp4', 'mp4', function () {
                    playMovieVoice(item);
                });
            });
            // лучшее качество каждой озвучки узнаём заранее, ссылки при этом не кэшируем
            eachLimit(items, 3, function (item, done) {
                if (destroyed) return done();
                track(fetchVideo(item.vkId, state.vt, function (qualities) {
                    var best = bestQualityLabel(qualities);
                    if (!destroyed && best) {
                        rows[items.indexOf(item)].find('.torrent-file__size').text('LordFilm · до ' + best);
                    }
                    done();
                }, function () { done(); }));
            }, function () { });
        }

        function playMovieVoice(item) {
            self.activity.loader(true);
            setHead('Получаю ссылку: ' + voiceLabel(item) + '…');
            track(fetchVideo(item.vkId, state.vt, function (qualities, pick) {
                if (destroyed) return;
                self.activity.loader(false);
                setHead((state.playlist.titleName || cardTitle()) + ' · LordFilm');
                if (!pick) return Noty.show('LordFilm: нет играбельного качества', { time: 4000 });
                var title = (state.playlist.titleName || cardTitle()) + ' · ' + voiceLabel(item);
                playCommon(buildElement(object.movie, title, qualities, pick, 0, 0));
            }, function () {
                if (destroyed) return;
                self.activity.loader(false);
                Noty.show('LordFilm: не удалось получить поток', { time: 4000 });
            }));
        }

        // --- сериал: сезоны ---

        function renderSeasons() {
            state.level = 'seasons';
            state.season = null;
            scroll.clear();
            setHead((state.playlist.titleName || cardTitle()) + ' · LordFilm');
            state.seasons.forEach(function (s) {
                addRow('Сезон ' + s.season, s.episodes.length + ' серий · озвучек: ' + s.voices.length, '', function () {
                    last = false;
                    renderEpisodes(s, defaultVoice(s, Storage.get(KEY_VOICE, '')));
                });
            });
        }

        // --- сериал: серии выбранного сезона в одной озвучке ---

        function renderEpisodes(s, voice) {
            state.level = 'episodes';
            state.season = s;
            state.voice = voice;
            var myRun = ++runId;
            scroll.clear();

            var voiceInfo = s.voices.filter(function (v) { return v.key == voice; })[0];
            setHead('Сезон ' + s.season + ' · ' + (voiceInfo ? voiceInfo.label : 'LordFilm'));

            if (s.voices.length > 1) {
                addRow('Озвучка: ' + (voiceInfo ? voiceInfo.label : '—'), 'Нажмите, чтобы сменить (' + s.voices.length + ' вариантов)', '', function () {
                    chooseVoice(s);
                });
            }

            var rows = [];
            var elements = {};
            s.episodes.forEach(function (ep) {
                var variant = variantFor(ep, voice);
                rows.push(addRow('Серия ' + ep.episode, voiceLabel(variant) + ' · жду ссылку…', 'mp4', function () {
                    playEpisode(s, ep, voice, elements);
                }));
            });
            Lampa.Controller.toggle('content');

            eachLimit(s.episodes, 5, function (ep, done) {
                if (destroyed || myRun != runId) return done();
                var variant = variantFor(ep, voice);
                track(fetchVideo(variant.vkId, state.vt, function (qualities, pick) {
                    if (destroyed || myRun != runId) return done();
                    if (pick) elements[ep.episode] = buildElement(object.movie, 'Серия ' + ep.episode, qualities, pick, s.season, ep.episode);
                    rows[s.episodes.indexOf(ep)].find('.torrent-file__size').text(
                        voiceLabel(variant) + (pick ? ' · до ' + bestQualityLabel(qualities) : ' · ссылка недоступна')
                    );
                    done();
                }, function () { done(); }));
            }, function () { });
        }

        function chooseVoice(s) {
            var back = Lampa.Controller.enabled().name;
            Lampa.Select.show({
                title: 'Озвучка',
                items: s.voices.map(function (v) {
                    return { title: v.label, subtitle: v.count + ' из ' + s.episodes.length + ' серий', key: v.key, selected: v.key == state.voice };
                }),
                onSelect: function (item) {
                    Storage.set(KEY_VOICE, item.key);
                    last = false;
                    renderEpisodes(s, item.key);
                },
                onBack: function () {
                    Lampa.Controller.toggle(back);
                }
            });
        }

        /** Серия играет со СВЕЖЕЙ ссылкой: старые живут около суток и привязаны к IP */
        function playEpisode(s, ep, voice, elements) {
            var variant = variantFor(ep, voice);
            function launch(element) {
                var playlist = s.episodes.map(function (e) { return elements[e.episode]; }).filter(Boolean);
                playCommon(element, playlist);
            }
            self.activity.loader(true);
            track(fetchVideo(variant.vkId, state.vt, function (qualities, pick) {
                if (destroyed) return;
                self.activity.loader(false);
                if (pick) {
                    elements[ep.episode] = buildElement(object.movie, 'Серия ' + ep.episode, qualities, pick, s.season, ep.episode);
                    return launch(elements[ep.episode]);
                }
                if (elements[ep.episode]) return launch(elements[ep.episode]);
                Noty.show('LordFilm: нет играбельного качества', { time: 4000 });
            }, function () {
                if (destroyed) return;
                self.activity.loader(false);
                if (elements[ep.episode]) return launch(elements[ep.episode]);
                Noty.show('LordFilm: не удалось получить поток', { time: 4000 });
            }));
        }

        // --- старт ---

        function onPlaylist(data) {
            if (destroyed) return;
            self.activity.loader(false);
            if (!data || typeof data != 'object' || !(data.items instanceof Array)) {
                Noty.show('LordFilm: API вернул неожиданный формат', { time: 4000 });
                return fail('LordFilm: некорректный ответ API', 'API LordFilm ответил, но без списка файлов.');
            }
            if (!data.items.length) {
                return fail('LordFilm: не найдено', 'На LordFilm это не нашлось (или у фильма нет загруженных копий).');
            }
            state.playlist = data;
            state.vt = (typeof data.vt == 'string' && data.vt) || '';  // токен для /video
            if (data.isSerial) {
                state.seasons = groupSeasons(data.items);
                if (state.seasons.length == 1) renderEpisodes(state.seasons[0], defaultVoice(state.seasons[0], Storage.get(KEY_VOICE, '')));
                else renderSeasons();
            } else {
                setHead((data.titleName || cardTitle()) + ' · LordFilm');
                renderVoices();
            }
            Lampa.Controller.toggle('content');
        }

        function run() {
            setHead('Ищу на LordFilm: ' + cardTitle() + '…');
            resolvePlaylist(object.movie, function (target) {
                if (destroyed) return;
                state.idKey = target.idKey;
                track(getJson(target.url, onPlaylist, function () {
                    if (destroyed) return;
                    fail('LordFilm: API не ответил', 'API LordFilm не ответил. Попробуйте позже.');
                }));
            }, function (err) {
                if (destroyed) return;
                fail('LordFilm: ' + (err || 'не найдено'), 'Не удалось найти фильм: ' + (err || 'нет данных'));
            }, networks);
        }

        function navigatorCan(dir) {
            try { return typeof Navigator !== 'undefined' && Navigator.canmove(dir); } catch (e) { return false; }
        }

        function navigatorMove(dir) {
            try { if (typeof Navigator !== 'undefined') Navigator.move(dir); } catch (e) { }
        }

        this.create = function () { return this.render(); };

        this.initialize = function () {
            this.activity.loader(true);
            run();
            return this.render();
        };

        this.start = function () {
            if (!initialized) {
                initialized = true;
                this.initialize();
            }
            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(scroll.render(true), explorer.render(true));
                    Lampa.Controller.collectionFocus(last || false, scroll.render(true));
                },
                up: function () {
                    if (navigatorCan('up')) navigatorMove('up');
                    else Lampa.Controller.toggle('head');
                },
                down: function () { navigatorMove('down'); },
                right: function () { if (navigatorCan('right')) navigatorMove('right'); },
                left: function () {
                    if (navigatorCan('left')) navigatorMove('left');
                    else explorer.toggle();
                },
                back: function () { self.back(); }
            });
            Lampa.Controller.toggle('content');
        };

        /** Из серий возвращаемся к сезонам (если их несколько), иначе выходим */
        this.back = function () {
            if (state.level == 'episodes' && state.seasons.length > 1) {
                last = false;
                renderSeasons();
                Lampa.Controller.toggle('content');
            } else {
                Lampa.Activity.backward();
            }
        };

        this.pause = function () { };
        this.stop = function () { };
        this.render = function (js) { return explorer.render(js); };

        this.destroy = function () {
            destroyed = true;
            runId++;
            networks.forEach(function (n) { try { n.clear(); } catch (e) { } });
            networks = [];
            explorer.destroy();
            scroll.destroy();
        };
    }

    // ------------------------------------------------------------------
    // Кнопка на карточке фильма
    // ------------------------------------------------------------------

    var BUTTON_HTML =
        '<div class="full-start__button selector view--online lordfilm--button" data-subtitle="кино с LordFilm">' +
        '  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm1 2v12h14V6H5zm4 2.5 6 3.5-6 3.5v-7z"/></svg>' +
        '  <span>LordFilm</span>' +
        '</div>';

    function openLordFilm(movie) {
        Lampa.Component.add('lordfilm_online', component);
        Lampa.Activity.push({
            url: '',
            title: 'LordFilm',
            component: 'lordfilm_online',
            movie: movie,
            search: movie.title || movie.name || '',
            page: 1
        });
    }

    function addButton(e) {
        if (!flagOn(KEY_BTN, true)) return;
        var body = e.body;
        if (!body || !body.length) return;
        if (body.find('.lordfilm--button').length) return;

        var btn = $(BUTTON_HTML);
        btn.on('hover:enter', function () {
            openLordFilm(e.data.movie);
        });

        // после кнопки «Онлайн» (free-online), иначе после торрентов, иначе в контейнер
        var freebtn = body.find('.free-online--button');
        var torrent = body.find('.view--torrent');
        var container = body.find('.buttons--container');
        if (freebtn.length) freebtn.after(btn);
        else if (torrent.length) torrent.after(btn);
        else if (container.length) container.append(btn);
        else body.find('.full-start-new__buttons').append(btn);
    }

    // ------------------------------------------------------------------
    // Настройки
    // ------------------------------------------------------------------

    function registerSettings() {
        Lampa.SettingsApi.addComponent({
            component: 'lordfilm',
            name: 'LordFilm',
            icon: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm5 4.5 6 3.5-6 3.5v-7z"/></svg>'
        });

        Lampa.SettingsApi.addParam({
            component: 'lordfilm',
            param: { name: KEY_BTN, type: 'trigger', default: true },
            field: {
                name: 'Кнопка «LordFilm» на карточке',
                description: 'Показывать кнопку рядом с торрентами'
            }
        });

        Lampa.SettingsApi.addParam({
            component: 'lordfilm',
            param: {
                name: KEY_QUALITY, type: 'select', default: 'auto',
                values: {
                    'auto': 'Авто (лучшее)',
                    '2160': '4K (2160p)',
                    '1080': '1080p',
                    '720': '720p',
                    '480': '480p',
                    '360': '360p'
                }
            },
            field: {
                name: 'Предпочитаемое качество',
                description: 'Если выбранного нет, берётся ближайшее ниже, а затем ближайшее выше. 4K есть не у всех фильмов'
            }
        });
    }

    // ------------------------------------------------------------------
    // Запуск
    // ------------------------------------------------------------------

    function init() {
        registerSettings();

        Lampa.Listener.follow('full', function (e) {
            if (e.type == 'complite') addButton(e);
        });

        // карточка уже открыта (плагин догрузился позже)
        try {
            var active = Lampa.Activity.active();
            if (active && active.component == 'full' && active.card) {
                addButton({
                    body: active.activity.render(),
                    data: { movie: active.card }
                });
            }
        } catch (e) { }

        console.log('LordFilmOnline HQ v3', 'init, api:', PLAPI, 'pub:', PUB);
    }

    // внутренности для тестов
    window.lordfilm_online_internal = {
        norm: norm,
        isSerialCard: isSerialCard,
        flagOn: flagOn,
        voiceWeight: voiceWeight,
        itemWeight: itemWeight,
        bestVoice: bestVoice,
        voiceLabel: voiceLabel,
        voiceKey: voiceKey,
        sourcesToQuality: sourcesToQuality,
        pickQuality: pickQuality,
        bestQualityLabel: bestQualityLabel,
        groupSeasons: groupSeasons,
        defaultVoice: defaultVoice,
        variantFor: variantFor,
        progressHash: progressHash,
        cleanImdb: cleanImdb,
        resolvePlaylist: resolvePlaylist,
        fetchVideo: fetchVideo,
        playlistUrlImdb: playlistUrlImdb,
        playlistUrlKp: playlistUrlKp,
        videoUrl: videoUrl,
        extractPageLinks: extractPageLinks,
        extractKpId: extractKpId,
        sha256Hex: sha256Hex,
        eachLimit: eachLimit,
        VP_SECRET: VP_SECRET,
        PLAPI: PLAPI,
        PUB: PUB
    };

    if (window.appready) init();
    else {
        Lampa.Listener.follow('app', function (e) {
            if (e.type == 'ready') init();
        });
    }
})();
