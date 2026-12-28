/**
 * Плагин "Mouse LongPress" для Lampa
 * Эмулирует долгое нажатие мышью на элементах истории поиска
 * для вызова контекстного меню (удаление из истории)
 * 
 * Версия: 1.0
 * Совместимость: Lampa (Android TV, WebOS, Tizen, Desktop)
 */
(function() {
    'use strict';

    // Проверка, что мы внутри Lampa
    if (typeof Lampa === 'undefined') {
        console.warn('[LongPress] Lampa не обнаружена, плагин не активирован');
        return;
    }

    // ==================== НАСТРОЙКИ ====================
    const CONFIG = {
        HOLD_TIME: 600,          // Время удержания в мс (стандарт для longpress)
        VISUAL_FEEDBACK: true,   // Показывать индикатор удержания
        DEBUG: false             // Выводить отладочную информацию в консоль
    };
    // ==================================================

    let pressTimer = null;
    let isPressed = false;
    let currentTarget = null;
    let feedbackEl = null;

    // Селекторы элементов истории поиска в Lampa
    // (покрывают разные версии и темы оформления)
    const HISTORY_SELECTORS = [
        '.history-item',
        '.search-history .selectbox-item',
        '.search-history .full-start__item',
        '.search-history .card',
        '.full-start .history .item',
        '[data-history-item]',
        '.search__history .item',
        '.search-history__item'
    ].join(', ');

    function log(...args) {
        if (CONFIG.DEBUG) console.log('[LongPress]', ...args);
    }

    // Проверка, что клик был по элементу истории
    function findHistoryItem(target) {
        if (!target || !target.closest) return null;
        return target.closest(HISTORY_SELECTORS);
    }

    // Создание визуального индикатора удержания
    function createFeedback(element) {
        if (!CONFIG.VISUAL_FEEDBACK) return;
        removeFeedback();

        feedbackEl = document.createElement('div');
        feedbackEl.style.cssText = `
            position: fixed;
            top: 20px;
            left: 50%;
            transform: translateX(-50%);
            background: rgba(0, 0, 0, 0.85);
            color: #fff;
            padding: 10px 20px;
            border-radius: 8px;
            font-size: 14px;
            z-index: 999999;
            pointer-events: none;
            opacity: 0;
            transition: opacity 0.2s;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        `;
        feedbackEl.textContent = 'Удерживайте для удаления...';
        document.body.appendChild(feedbackEl);
        requestAnimationFrame(() => {
            if (feedbackEl) feedbackEl.style.opacity = '1';
        });
    }

    function removeFeedback() {
        if (feedbackEl && feedbackEl.parentNode) {
            feedbackEl.style.opacity = '0';
            setTimeout(() => {
                if (feedbackEl && feedbackEl.parentNode) {
                    feedbackEl.parentNode.removeChild(feedbackEl);
                }
                feedbackEl = null;
            }, 200);
        }
    }

    // Эмуляция события долгого нажатия
    function triggerLongPress(element, event) {
        log('Триггер longpress для:', element);

        // Вариант 1: Событие contextmenu (используется в Lampa для контекстного меню)
        const contextEvent = new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: event.clientX,
            clientY: event.clientY,
            button: 2
        });
        element.dispatchEvent(contextEvent);

        // Вариант 2: Кастомное событие longpress (некоторые версии Lampa используют его)
        try {
            const longPressEvent = new CustomEvent('longpress', {
                bubbles: true,
                cancelable: true,
                detail: { originalEvent: event }
            });
            element.dispatchEvent(longPressEvent);
        } catch (e) {
            log('CustomEvent не поддерживается:', e);
        }

        // Вариант 3: Имитация нажатия кнопки Menu на пульте (keyCode 18 - Alt/Menu)
        try {
            const keyEvent = new KeyboardEvent('keydown', {
                key: 'Menu',
                code: 'AltLeft',
                keyCode: 18,
                which: 18,
                bubbles: true,
                cancelable: true
            });
            document.dispatchEvent(keyEvent);
        } catch (e) {
            log('KeyboardEvent не поддерживается:', e);
        }
    }

    // ==================== ОБРАБОТЧИКИ СОБЫТИЙ ====================

    function onMouseDown(e) {
        // Только левая кнопка мыши
        if (e.button !== 0) return;

        const historyItem = findHistoryItem(e.target);
        if (!historyItem) return;

        log('mousedown на элементе истории:', historyItem);

        isPressed = true;
        currentTarget = historyItem;

        createFeedback(historyItem);

        pressTimer = setTimeout(() => {
            if (isPressed && currentTarget) {
                triggerLongPress(currentTarget, e);
                removeFeedback();
                isPressed = false;
                currentTarget = null;
            }
        }, CONFIG.HOLD_TIME);
    }

    function onMouseUp(e) {
        if (pressTimer) {
            clearTimeout(pressTimer);
            pressTimer = null;
        }
        if (isPressed) {
            removeFeedback();
            isPressed = false;
            currentTarget = null;
        }
    }

    function onMouseMove(e) {
        // Если курсор сильно сместился - отменяем longpress
        if (pressTimer && currentTarget) {
            // Опционально: можно отслеживать смещение и отменять
        }
    }

    function onMouseLeave() {
        if (pressTimer) {
            clearTimeout(pressTimer);
            pressTimer = null;
        }
        removeFeedback();
        isPressed = false;
        currentTarget = null;
    }

    // Блокируем стандартное контекстное меню браузера на элементах истории
    function onContextMenu(e) {
        const historyItem = findHistoryItem(e.target);
        if (historyItem) {
            e.preventDefault();
            e.stopPropagation();
            return false;
        }
    }

    // ==================== ИНИЦИАЛИЗАЦИЯ ====================

    function init() {
        // Используем capture-фазу для гарантированного перехвата
        document.addEventListener('mousedown', onMouseDown, true);
        document.addEventListener('mouseup', onMouseUp, true);
        document.addEventListener('mousemove', onMouseMove, true);
        document.addEventListener('mouseleave', onMouseLeave, true);
        document.addEventListener('contextmenu', onContextMenu, true);

        // Предотвращаем стандартное контекстное меню на всём документе
        // (только если оно вызвано на элементе истории)
        log('Плагин инициализирован. Удерживайте ЛКМ ' + CONFIG.HOLD_TIME + ' мс на элементе истории.');
    }

    // Запускаем после полной загрузки DOM
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // Очистка при выгрузке страницы
    window.addEventListener('beforeunload', function() {
        if (pressTimer) clearTimeout(pressTimer);
        removeFeedback();
    });
})();