(function () {
    'use strict';

    if (window.plugin_mouse_click) return;
    window.plugin_mouse_click = true;

    var down = null, x = 0, y = 0, pressed = 0, clicked = 0, longed = 0;

    function find(node) {
        while (node && node.nodeType === 1) {
            if (node.classList.contains('selector')) return node;
            node = node.parentNode;
        }
        return null;
    }

    // Без плавных анимаций интерфейс откликается быстрее,
    // а запрет выделения и перетаскивания не даёт мышке «съедать» клик
    var style = document.createElement('style');
    style.innerHTML =
        '* { transition: none !important; -webkit-user-select: none !important; user-select: none !important; -webkit-user-drag: none !important; }' +
        'input, textarea { -webkit-user-select: text !important; user-select: text !important; }' +
        '.selector { cursor: pointer; }';
    document.head.appendChild(style);

    document.addEventListener('dragstart', function (e) {
        e.preventDefault();
    }, true);

    document.addEventListener('hover:long', function () {
        longed = Date.now();
    }, true);

    window.addEventListener('click', function () {
        clicked = Date.now();
    }, true);

    window.addEventListener('mousedown', function (e) {
        if (e.button !== 0) return;

        var elem = find(e.target);
        if (!elem) return;

        down = elem;
        x = e.clientX;
        y = e.clientY;
        pressed = Date.now();
    }, true);

    window.addEventListener('mouseup', function (e) {
        var elem = down, since = pressed;
        down = null;

        if (!elem || e.button !== 0) return;
        if (Date.now() - since > 800 || longed >= since) return;            // это было удержание
        if (Math.abs(e.clientX - x) > 40 || Math.abs(e.clientY - y) > 40) return; // это была прокрутка

        // Если приставка не прислала клик сама, нажимаем за неё
        setTimeout(function () {
            if (clicked < since && document.body.contains(elem)) elem.click();
        }, 80);
    }, true);
})();
