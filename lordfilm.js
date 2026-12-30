/**
 * LORDFILM ONLINE HQ v4 — онлайн-просмотр фильмов и сериалов в Lampa (LordFilm / cdnvideohub)
 * =========================================================================================
 * Заменяет lordfilm_online.js: ставьте что-то одно (защита от двойной загрузки общая).
 *
 * Что исправлено в v4 (30.12.2026, по результатам разбора обоих сценариев «не играет»):
 *  1. «Не удалось получить поток» (ПК). API cdnvideohub стал требовать у запроса
 *     /player/sv/video два условия: браузерный User-Agent и заголовок Origin любого
 *     http(s)-сайта. Отсутствует любой из них — ответ {"error":"forbidden"} (HTTP 403).
 *     Плагин теперь шлёт Origin: https://lampa.tv (проверено живыми запросами: с ним
 *     API отвечает 200). Заголовок ставится через Lampa.Reguest().native(..., {headers}),
 *     на Android (OkHttp) применяется напрямую; в браузере Origin добавляется сам.
 *     Если не получилось — автоматический повтор без заголовков и запоминание рабочего
 *     режима на время сеанса.
 *     ВАЖНО: User-Agent НЕ подменяется. Ссылка потока привязывается к семейству UA
 *     (параметр srcAg): подмена на десктопный Chrome делает поток непригодным для
 *     ExoPlayer/MXPlayer/VLC и телевизоров (проверено: HTTP 400).
 *  2. «Видео не найдено или повреждено» (Android). Ссылки потока привязаны к IP
 *     запросившего (srcIp=...) и к User-Agent. Если запрос API и воспроизведение
 *     идут с разных IP (прокси в настройках Lampa, VPN с раздельным туннелированием)
 *     или плеер внешний с несовместимым UA — CDN отвергает поток. Для точной
 *     диагностики добавлен экран «Диагностика» (строка в списке озвучек/серий):
 *     показывает IP запросов, srcAg/srcIp полученной ссылки, доступность потока
 *     и конкретный вывод, что именно не совпадает.
 *
 * Из v2/v3: честные числовые ключи качества (2160p…144p, сортировка parseInt),
 * нормализация имён озвучек и таблицы весов, одна озвучка на сезон с переключателем,
 * прогресс просмотра без привязки к озвучке, запасное зеркало для карточек без IMDb id
 * (lordfilm-baza.info + актуальное зеркало, оба формата ссылок, KP id из data-title-id
 * и из встроенного плеера nextembed).
 *
 * Ссылки на поток привязаны к IP и живут около суток, поэтому при воспроизведении
 * запрашиваются заново. Правила: ES5, IIFE.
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
    var ORIGIN_HEADER = 'https://lampa.tv'; // любой http(s)-Origin принимается API

    // Зеркала LordFilm для запасного поиска (когда нет IMDb id): по порядку.
    var MIRRORS = ['https://lordfilm-baza.info', 'https://lordfilm26-kino66.lat'];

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

    Object.keys(VOICE_WEIGHTS_RAW).forEach(function (k) {
        VOICE_WEIGHTS[norm(k)] = VOICE_WEIGHTS_RAW[k];
    });

    function isSerialCard(card) {
        return Boolean(card.name || card.number_of_seasons || card.first_air_date);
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

    /**
     * Базовый запрос. native() поддерживает opts.headers (в т.ч. forbidden-заголовки
     * на Android, где сеть идёт через OkHttp); в старых сборках Lampa падаем на silent().
     * error получает численный HTTP-статус (0 — если недоступен).
     */
    function request(url, call, error, post_data, headers) {
        var net = new Lampa.Reguest();
        net.timeout(20000);
        var opts = { dataType: 'text' };
        if (headers) opts.headers = headers;
        var method = net.native ? 'native' : 'silent';
        net[method](url, function (data) {
            call(data);
        }, function (a, c) {
            var s = (typeof c === 'number' && c > 0) ? c : (a && a.status) || 0;
            if (error) error(s);
        }, post_data || false, opts);
        return net;
    }

    function getJson(url, call, error, headers) {
        return request(url, function (text) {
            var data = null;
            try { data = JSON.parse(text); } catch (e) { }
            call(data, text);
        }, error, false, headers);
    }

    function getText(url, call, error, post_data, headers) {
        return request(url, call, error, post_data, headers);
    }

    /**
     * each с ограничением параллельности (ES5, без Promise).
     * worker(item, done) обязан вызвать done() ровно один раз.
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
    // API LordFilm/cdnvideohub
    // ------------------------------------------------------------------

    function playlistUrlImdb(imdb) {
        return PLAPI + '/player/sv/playlist?pub=' + PUB + '&id=' + encodeURIComponent(imdb) + '&aggr=imdb';
    }

    function playlistUrlKp(kp, pub) {
        return PLAPI + '/player/sv/playlist?pub=' + (pub || PUB) + '&id=' + encodeURIComponent(kp) + '&aggr=kp';
    }

    function videoUrl(vkId) {
        return PLAPI + '/player/sv/video/' + encodeURIComponent(vkId);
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

    // ---- режим заголовков для API видео ----
    // 0 — добавлять Origin (нужно приложениям без своего Origin: десктоп-сборки, TV),
    // 1 — без заголовков (браузер проставит Origin сам, а форсированный может мешать).
    // Режим подбирается первым же запросом и запоминается на сеанс.
    var apiHeaderMode = 0;

    function apiVideoHeaders(mode) {
        return mode === 0 ? { 'Origin': ORIGIN_HEADER } : null;
    }

    /**
     * Свежая ссылка на поток: call(qualities, pick), pick может быть null.
     * Сначала пробуем текущий режим заголовков, при неудаче — другой и запоминаем его.
     * Возвращает объект с clear() для отмены.
     */
    function fetchVideo(vkId, call, error) {
        var nets = [];
        function attempt(mode, onErr) {
            nets.push(getJson(videoUrl(vkId), function (data) {
                apiHeaderMode = mode;
                var qualities = sourcesToQuality(data && data.sources);
                call(qualities, pickQuality(qualities, Storage.get(KEY_QUALITY, 'auto')));
            }, onErr, apiVideoHeaders(mode)));
        }
        attempt(apiHeaderMode, function () {
            attempt(1 - apiHeaderMode, function () {
                if (error) error();
            });
        });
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
        var state = { level: 'empty', playlist: null, seasons: [], season: null, voice: '', idKey: '' };
        var networks = [];

        explorer.appendFiles(scroll.render(true));
        scroll.minus(explorer.render(true).find('.explorer__files-head'));
        explorer.appendHead(head);

        function setHead(text) { head.text(text); }

        function track(net) { if (!destroyed) networks.push(net); return net; }

        function cardTitle() { return object.movie.title || object.movie.name || ''; }

        function rowHtml(title, subtitle) {
            return $(
                '<div class="torrent-file selector lordfilm-row">' +
                '  <div class="torrent-file__title">' + $('<div>').text(title).html() + '</div>' +
                '  <div class="torrent-file__size">' + $('<div>').text(subtitle || '').html() + '</div>' +
                '</div>'
            );
        }

        function addRow(title, subtitle, onEnter) {
            var el = rowHtml(title, subtitle);
            el.on('hover:enter', onEnter || function () { }).on('hover:focus', function (e) { last = e.target; });
            scroll.append(el);
            return el;
        }

        function setRow(el, subtitle) {
            el.find('.torrent-file__size').text(subtitle);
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
            addRow('Диагностика', 'Проверить, почему не работает', function () {
                renderDiagnostics();
            });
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
            addRow('Диагностика', 'Проверить работу LordFilm на этом устройстве', function () {
                renderDiagnostics();
            });
            var items = state.playlist.items.slice().sort(function (a, b) {
                return itemWeight(b) - itemWeight(a);
            });
            var rows = items.map(function (item) {
                return addRow(voiceLabel(item), 'LordFilm · mp4', function () {
                    playMovieVoice(item);
                });
            });
            // лучшее качество каждой озвучки узнаём заранее, ссылки при этом не кэшируем
            eachLimit(items, 3, function (item, done) {
                if (destroyed) return done();
                track(fetchVideo(item.vkId, function (qualities) {
                    var best = bestQualityLabel(qualities);
                    if (!destroyed && best) {
                        setRow(rows[items.indexOf(item)], 'LordFilm · до ' + best);
                    }
                    done();
                }, function () { done(); }));
            }, function () { });
        }

        function playMovieVoice(item) {
            self.activity.loader(true);
            setHead('Получаю ссылку: ' + voiceLabel(item) + '…');
            track(fetchVideo(item.vkId, function (qualities, pick) {
                if (destroyed) return;
                self.activity.loader(false);
                setHead((state.playlist.titleName || cardTitle()) + ' · LordFilm');
                if (!pick) return Noty.show('LordFilm: нет играбельного качества', { time: 4000 });
                var title = (state.playlist.titleName || cardTitle()) + ' · ' + voiceLabel(item);
                playCommon(buildElement(object.movie, title, qualities, pick, 0, 0));
            }, function () {
                if (destroyed) return;
                self.activity.loader(false);
                Noty.show('LordFilm: не удалось получить поток (API видео отклонил запрос)', { time: 5000 });
            }));
        }

        // --- сериал: сезоны ---

        function renderSeasons() {
            state.level = 'seasons';
            state.season = null;
            scroll.clear();
            setHead((state.playlist.titleName || cardTitle()) + ' · LordFilm');
            addRow('Диагностика', 'Проверить работу LordFilm на этом устройстве', function () {
                renderDiagnostics();
            });
            state.seasons.forEach(function (s) {
                addRow('Сезон ' + s.season, s.episodes.length + ' серий · озвучек: ' + s.voices.length, function () {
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
                addRow('Озвучка: ' + (voiceInfo ? voiceInfo.label : '—'), 'Нажмите, чтобы сменить (' + s.voices.length + ' вариантов)', function () {
                    chooseVoice(s);
                });
            }

            var rows = [];
            var elements = {};
            s.episodes.forEach(function (ep) {
                var variant = variantFor(ep, voice);
                rows.push(addRow('Серия ' + ep.episode, voiceLabel(variant) + ' · жду ссылку…', function () {
                    playEpisode(s, ep, voice, elements);
                }));
            });
            Lampa.Controller.toggle('content');

            eachLimit(s.episodes, 5, function (ep, done) {
                if (destroyed || myRun != runId) return done();
                var variant = variantFor(ep, voice);
                track(fetchVideo(variant.vkId, function (qualities, pick) {
                    if (destroyed || myRun != runId) return done();
                    if (pick) elements[ep.episode] = buildElement(object.movie, 'Серия ' + ep.episode, qualities, pick, s.season, ep.episode);
                    setRow(rows[s.episodes.indexOf(ep)],
                        voiceLabel(variant) + (pick ? ' · до ' + bestQualityLabel(qualities) : ' · ссылка недоступна'));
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
            track(fetchVideo(variant.vkId, function (qualities, pick) {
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
                Noty.show('LordFilm: не удалось получить поток (API видео отклонил запрос)', { time: 5000 });
            }));
        }

        // --- диагностика ---

        /**
         * Пошаговая проверка всей цепочки на фиксированном тестовом фильме
         * («Начало», imdb 1375666): IP запросов -> плейлист -> API видео ->
         * доступность самого потока. Показывает srcIp/srcAg полученной ссылки —
         * по ним видно рассинхрон IP (прокси/VPN) и семейства User-Agent.
         */
        function renderDiagnostics() {
            state.level = 'diag';
            scroll.clear();
            setHead('LordFilm · Диагностика');
            Lampa.Controller.toggle('content');

            var myRun = ++runId;

            var rows = {
                ip: addRow('1. IP запросов приложения', 'проверяю…', function () { renderDiagnostics(); }),
                ua: addRow('2. User-Agent', '…'),
                pl: addRow('3. Плейлист API', 'проверяю…'),
                vid: addRow('4. API видео (ссылки потока)', 'проверяю…'),
                stream: addRow('5. Сам поток (проверка CDN)', 'жду ссылку…'),
                total: addRow('Итог', '…')
            };

            var info = { ip: '', ua: navigator.userAgent || '', plStatus: 0, plItems: 0, vidStatus: 0, srcIp: '', srcAg: '', streamStatus: -1 };

            function finish() {
                if (destroyed || myRun != runId) return;
                var msg;
                if (!info.ip && !info.plStatus) {
                    msg = 'Сеть недоступна: не ответил даже сервис определения IP.';
                } else if (info.plStatus) {
                    msg = 'Плейлист недоступен (HTTP ' + info.plStatus + '). Проверьте интернет/заблокирован ли plapi.cdnvideohub.com.';
                } else if (!info.plItems) {
                    msg = 'Плейлист пуст: у тестового фильма нет копий (неожиданно).';
                } else if (info.vidStatus) {
                    msg = 'API видео отклонило запрос (HTTP ' + info.vidStatus + '): платформа не передаёт заголовок Origin. Обновите Lampa или используйте веб-версию в браузере.';
                } else if (info.srcIp && info.ip && info.srcIp != info.ip) {
                    msg = 'Рассинхрон IP: запросы идут с ' + info.ip + ', а ссылка потока привязана к ' + info.srcIp + '. Отключите прокси в настройках Lampa и VPN с раздельным туннелированием.';
                } else if (info.streamStatus == 400 || info.streamStatus == 403) {
                    msg = 'CDN отверг поток (HTTP ' + info.streamStatus + '): IP или User-Agent плеера не совпадает с запросившим ссылку. Отключите внешний плеер (Настройки → Плеер → встроенный), проверьте прокси/VPN.';
                } else if (info.streamStatus > 0) {
                    msg = 'Поток недоступен (HTTP ' + info.streamStatus + ').';
                } else if (info.streamStatus == 0) {
                    msg = 'Поток недоступен: сеть не ответила.';
                } else {
                    msg = 'Всё работает: ссылка получена и поток доступен. Если видео всё равно не играет — дело в плеере: включите встроенный плеер Lampa и отключите прокси.';
                }
                setRow(rows.total, msg);
            }

            setRow(rows.ua, (info.ua || '?').slice(0, 60));

            // 1. IP запросов — как его видит внешний сервис (тот же сетевой стек, что у API)
            track(getJson('https://api.ipify.org?format=json', function (data) {
                if (destroyed || myRun != runId) return;
                info.ip = (data && data.ip) || '';
                setRow(rows.ip, info.ip || 'не удалось определить');
                stepPlaylist();
            }, function (s) {
                if (destroyed || myRun != runId) return;
                setRow(rows.ip, 'HTTP ' + s + ' — сеть недоступна?');
                stepPlaylist();
            }));

            // 2-3. Плейлист -> первое видео
            var savedMode = apiHeaderMode;

            function stepPlaylist() {
                track(getJson(playlistUrlImdb('1375666'), function (data) {
                    if (destroyed || myRun != runId) return;
                    info.plStatus = 0;
                    info.plItems = (data && data.items && data.items.length) || 0;
                    setRow(rows.pl, 'HTTP 200' + (data && data.titleName ? ' · ' + data.titleName : '') + ' · озвучек: ' + info.plItems);
                    if (info.plItems) stepVideo(data.items[0].vkId);
                    else finish();
                }, function (s) {
                    if (destroyed || myRun != runId) return;
                    info.plStatus = s || 1;
                    setRow(rows.pl, 'HTTP ' + info.plStatus);
                    finish();
                }));
            }

            function stepVideo(vkId) {
                // оба режима заголовков, чтобы понять, какой работает на этой платформе
                track(getJson(videoUrl(vkId), function (data, text) {
                    if (destroyed || myRun != runId) return;
                    info.vidStatus = 0;
                    var src = (data && data.sources) || {};
                    var url = src.mpegFullHdUrl || src.mpegHighUrl || src.mpegMediumUrl || src.hlsUrl || '';
                    info.srcIp = (/(?:srcIp=([^&\s]+))|(?:\/srcIp\/([^/\s]+))/.exec(url) || []).slice(1).join('') || '';
                    info.srcAg = (/(?:srcAg=([^&\s]+))|(?:\/srcAg\/([^/\s]+))/.exec(url) || []).slice(1).join('') || '';
                    setRow(rows.vid, 'HTTP 200 · режим заголовков: ' + (apiHeaderMode == 0 ? 'с Origin' : 'без Origin') + ' · srcAg: ' + (info.srcAg || '—'));
                    stepStream(url);
                }, function (s) {
                    if (destroyed || myRun != runId) return;
                    if (savedMode == 0 && apiHeaderMode == 0) {
                        // первый режим не прошёл — пробуем второй до вынесения вердикта
                        apiHeaderMode = 1;
                        setRow(rows.vid, 'HTTP ' + (s || 0) + ' с Origin, пробую без…');
                        stepVideo(vkId);
                        return;
                    }
                    info.vidStatus = s || 1;
                    setRow(rows.vid, 'HTTP ' + info.vidStatus + ' (оба режима)');
                    finish();
                }, apiVideoHeaders(apiHeaderMode)));
            }

            function stepStream(url) {
                if (!url) {
                    info.streamStatus = -2;
                    setRow(rows.stream, 'нет ссылки потока в ответе');
                    return finish();
                }
                setRow(rows.stream, 'проверяю…');
                // без Origin (CDN его отвергает), с Range как у плеера
                track(request(url, function () {
                    if (destroyed || myRun != runId) return;
                    info.streamStatus = 200;
                    setRow(rows.stream, 'HTTP 200/206 — поток доступен для сети приложения');
                    finish();
                }, function (s) {
                    if (destroyed || myRun != runId) return;
                    info.streamStatus = s || 0;
                    setRow(rows.stream, 'HTTP ' + info.streamStatus + (s == 400 ? ' — CDN отверг запрос' : ''));
                    finish();
                }, false, { 'Range': 'bytes=0-0' }));
            }
        }

        // --- старт ---

        function onPlaylist(data, text) {
            if (destroyed) return;
            self.activity.loader(false);
            if (data === null && text === '') {
                return fail('LordFilm: не найдено', 'На LordFilm это не нашлось (API вернул пустой ответ).');
            }
            if (!data || typeof data != 'object' || !(data.items instanceof Array)) {
                Noty.show('LordFilm: API вернул неожиданный формат', { time: 4000 });
                return fail('LordFilm: некорректный ответ API', 'API LordFilm ответил, но без списка файлов.');
            }
            if (!data.items.length) {
                return fail('LordFilm: не найдено', 'На LordFilm это не нашлось (или у фильма нет загруженных копий).');
            }
            state.playlist = data;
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

        /** Из диагностики и серий возвращаемся назад, иначе выходим */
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

        console.log('LordFilmOnline HQ v4', 'init, api:', PLAPI, 'pub:', PUB);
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
        apiVideoHeaders: apiVideoHeaders,
        extractPageLinks: extractPageLinks,
        extractKpId: extractKpId,
        eachLimit: eachLimit,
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
