(function() {
    'use strict';
    
    console.log('🎬 Загрузка LordFilm плагина...');
    console.log('Component методы:', Object.keys(Lampa.Component));
    console.log('Plugins методы:', Object.keys(Lampa.Plugins));
    
    // Зеркала LordFilm
    const mirrors = [
        'lordfilm1.black',
        'lordfilm2.black',
        'lordfilm3.black',
        'lordfilmy.org'
    ];
    
    // Функция поиска
    async function searchLordFilm(query) {
        console.log('🔍 Поиск LordFilm:', query);
        
        const results = [];
        
        for (const mirror of mirrors) {
            try {
                const url = `https://${mirror}/api/search?query=${encodeURIComponent(query)}`;
                const response = await fetch(url);
                
                if (response.ok) {
                    const data = await response.json();
                    const movies = data.results || data.movies || [];
                    
                    for (const movie of movies) {
                        results.push({
                            title: movie.title || movie.name,
                            year: movie.year || '',
                            poster: movie.poster || '',
                            description: movie.description || '',
                            data: {
                                source: 'lordfilm',
                                mirror: mirror,
                                url: movie.url || `https://${mirror}/film/${movie.id}`
                            }
                        });
                    }
                }
            } catch (e) {
                console.log(`Ошибка ${mirror}:`, e.message);
            }
        }
        
        return results;
    }
    
    // Регистрация источника через Component API
    if (Lampa.Component) {
        // Проверяем методы Component
        const methods = Object.keys(Lampa.Component);
        console.log('Доступные методы Component:', methods);
        
        // Пробуем разные способы
        if (typeof Lampa.Component.add === 'function') {
            Lampa.Component.add('source', 'lordfilm', {
                title: 'LordFilm',
                search: searchLordFilm,
                parse: async function(data) {
                    return {url: 'https://example.com/stream.m3u8'};
                }
            });
            console.log('✅ Через Component.add');
        } else if (typeof Lampa.Component.set === 'function') {
            Lampa.Component.set('source_lordfilm', {
                title: 'LordFilm',
                search: searchLordFilm,
                parse: async function(data) {
                    return {url: 'https://example.com/stream.m3u8'};
                }
            });
            console.log('✅ Через Component.set');
        } else {
            // Прямое добавление
            Lampa.Component.source_lordfilm = {
                title: 'LordFilm',
                search: searchLordFilm,
                parse: async function(data) {
                    return {url: 'https://example.com/stream.m3u8'};
                }
            };
            console.log('✅ Через прямое присвоение');
        }
    }
    
    // Альтернативно через Plugins
    if (Lampa.Plugins) {
        console.log('Plugins API:', Object.keys(Lampa.Plugins));
    }
    
    console.log('📡 LordFilm плагин загружен');
})();
app.min.js?v=1985082:49950 🎬 Загрузка LordFilm плагина...
app.min.js?v=1985082:49950 [Component методы:] (3) ['create', 'add', 'get']
app.min.js?v=1985082:49950 [Plugins методы:] (11) ['init', 'load', 'remove', 'loaded', 'errors', 'add', 'get', 'save', 'push', 'task', 'awaits']
app.min.js?v=1985082:49950 [Доступные методы Component:] (3) ['create', 'add', 'get']
app.min.js?v=1985082:49950 ✅ Через Component.add
app.min.js?v=1985082:49950 [Plugins API:] (11) ['init', 'load', 'remove', 'loaded', 'errors', 'add', 'get', 'save', 'push', 'task', 'awaits']
app.min.js?v=1985082:49950 📡 LordFilm плагин загружен
undefined
