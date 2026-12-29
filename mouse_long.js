(function () {
    'use strict';

    if (window.plugin_mouse_long) return;
    window.plugin_mouse_long = true;

    var DELAY = 900;      // мс удержания
    var timer = null;
    var pressed = 0;      // время начала нажатия
    var seen = 0;         // когда последний раз было долгое нажатие
    var block = false;    // не открывать фильм после удержания
    var x = 0, y = 0;

    function find(node) {
        while (node && node.nodeType === 1) {
            if (node.classList.contains('selector')) return node;
            node = node.parentNode;
        }
        return null;
    }

    function fire(elem) {
        var e = document.createEvent('Event');
        e.initEvent('hover:long', false, true);
        elem.dispatchEvent(e);
    }

    function cancel() {
        clearTimeout(timer);
    }

    function point(e) {
        return e.touches ? e.touches[0] : e;
    }

    function start(e) {
        cancel();
        block = false;

        if (e.type === 'mousedown' && e.button !== 0) return;

        var elem = find(e.target);
        if (!elem) return;

        pressed = Date.now();
        x = point(e).clientX;
        y = point(e).clientY;

        timer = setTimeout(function () {
            // Lampa уже сама обработала удержание
            if (seen >= pressed) return;

            block = true;
            fire(elem);
        }, DELAY);
    }

    function move(e) {
        var p = point(e);
        if (Math.abs(p.clientX - x) > 20 || Math.abs(p.clientY - y) > 20) cancel();
    }

    document.addEventListener('hover:long', function () {
        seen = Date.now();
    }, true);

    document.addEventListener('mousedown', start, true);
    document.addEventListener('touchstart', start, true);
    document.addEventListener('mousemove', move, true);
    document.addEventListener('touchmove', move, true);
    document.addEventListener('mouseup', cancel, true);
    document.addEventListener('touchend', cancel, true);
    document.addEventListener('touchcancel', cancel, true);

    document.addEventListener('click', function (e) {
        if (!block) return;
        block = false;
        e.preventDefault();
        e.stopImmediatePropagation();
    }, true);

    // Правая кнопка мыши — тоже долгое нажатие
    document.addEventListener('contextmenu', function (e) {
        var elem = find(e.target);
        if (!elem) return;
        e.preventDefault();
        cancel();
        if (Date.now() - seen > 500) fire(elem);
    }, false);
})();
