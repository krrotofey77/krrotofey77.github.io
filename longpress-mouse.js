/**
 * Mouse History Delete
 * Удаление запросов из истории поиска удержанием ЛКМ.
 *
 * Для Lampa Uncensored
 * Версия 0.1.0
 */

(function () {
    'use strict';

    if (typeof Lampa === 'undefined') return;

    const CONFIG = {
        HOLD_TIME: 1500,
        SELECTOR: '.search-history-key',
        DEBUG: true
    };

    let timer = null;
    let pressedElement = null;
    let startX = 0;
    let startY = 0;
    let longPressed = false;

    function log() {
        if (CONFIG.DEBUG) {
            console.log('[MouseHistoryDelete]', ...arguments);
        }
    }

    function getText(element) {
        return (element.innerText || element.textContent || '').trim();
    }

    function getHistory() {
        try {
            return Lampa.Storage.get('search_history');
        } catch (e) {
            return null;
        }
    }

    function saveHistory(history) {
        try {
            Lampa.Storage.set('search_history', history);
            return true;
        } catch (e) {
            log('Ошибка сохранения:', e);
            return false;
        }
    }

    function removeHistoryItem(element) {
        const text = getText(element);

        if (!text) return false;

        const history = getHistory();

        if (!Array.isArray(history)) {
            log('История не найдена или имеет неизвестный формат');
            return false;
        }

        const index = history.findIndex(item => {
            if (typeof item === 'string') {
                return item.trim() === text;
            }

            if (item && typeof item === 'object') {
                return Object.values(item).some(value =>
                    typeof value === 'string' &&
                    value.trim() === text
                );
            }

            return false;
        });

        if (index === -1) {
            log('Запись не найдена:', text);
            return false;
        }

        history.splice(index, 1);

        if (!saveHistory(history)) return false;

        element.remove();

        log('Удалена запись:', text);

        return true;
    }

    function cancelPress() {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }

        pressedElement = null;
    }

    document.addEventListener('mousedown', function (e) {
        if (e.button !== 0) return;

        const element = e.target.closest(CONFIG.SELECTOR);

        if (!element) return;

        cancelPress();

        pressedElement = element;
        startX = e.clientX;
        startY = e.clientY;
        longPressed = false;

        timer = setTimeout(function () {
            if (!pressedElement) return;

            longPressed = true;

            const removed = removeHistoryItem(pressedElement);

            if (!removed) {
                log('Удаление не выполнено');
            }

            timer = null;
        }, CONFIG.HOLD_TIME);

    }, true);

    document.addEventListener('mousemove', function (e) {
        if (!timer) return;

        if (
            Math.abs(e.clientX - startX) > 12 ||
            Math.abs(e.clientY - startY) > 12
        ) {
            cancelPress();
        }
    }, true);

    document.addEventListener('mouseup', function () {
        cancelPress();
    }, true);

    document.addEventListener('click', function (e) {
        if (longPressed) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            longPressed = false;
        }
    }, true);

    document.addEventListener('contextmenu', function (e) {
        if (e.target.closest(CONFIG.SELECTOR)) {
            e.preventDefault();
        }
    }, true);

    log('Плагин загружен');

})();