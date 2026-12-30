(function () {
  'use strict';
  if (window.lampa_web_viewer) return;
  window.lampa_web_viewer = true;

  var KEY = 'web_viewer_list';

  function list() {
    var l = Lampa.Storage.get(KEY, '[]');
    return Array.isArray(l) ? l : [];
  }

  function normalize(url) {
    url = (url || '').trim();
    if (!url) return '';
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    return url;
  }

  function open(url, html) {
    var back = Lampa.Controller.enabled().name;
    var box = $('<div style="position:fixed;left:0;top:0;right:0;bottom:0;z-index:100000;background:#000;display:flex;flex-direction:column"></div>');
    var bar = $('<div style="display:flex;padding:.5em;background:#222"></div>');
    var frame = $('<iframe allow="autoplay; fullscreen; encrypted-media" allowfullscreen sandbox="allow-scripts allow-same-origin allow-forms allow-presentation" style="flex:1;border:0;width:100%;background:#fff"></iframe>');

    function close() {
      box.remove();
      Lampa.Controller.toggle(back);
    }

    function button(title, action) {
      $('<div style="padding:.5em 1.2em;margin-right:.5em;background:#444;color:#fff;border-radius:.4em;cursor:pointer"></div>')
        .text(title).on('click', action).appendTo(bar);
    }

    button('Закрыть', close);
    function load() {
      if (html) frame.attr('srcdoc', html);
      else frame.attr('src', url);
    }
    button('Обновить', load);

    box.append(bar).append(frame);
    $('body').append(box);
    load();

    Lampa.Controller.add('web_viewer', {
      toggle: function () {},
      back: close
    });
    Lampa.Controller.toggle('web_viewer');
  }

  function ask(title, value, done) {
    Lampa.Input.edit({ title: title, value: value, free: true, nosave: true }, done);
  }

  // Выбор HTML-файла с устройства; файл запоминается в списке.
  // Открывайте только свои файлы: скрипты в них имеют доступ к данным Lampa.
  function pickFile() {
    var input = $('<input type="file" accept=".html,.htm,text/html" style="display:none">');
    input.on('change', function () {
      var file = this.files[0];
      input.remove();
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var l = list();
        l.push({ name: file.name, html: reader.result });
        try { Lampa.Storage.set(KEY, l); }
        catch (e) { Lampa.Noty.show('Файл слишком большой, не сохранён'); }
        open('', reader.result);
      };
      reader.readAsText(file);
    });
    $('body').append(input);
    input[0].click();
  }

  function menu(back) {
    back = back || Lampa.Controller.enabled().name;
    var items = [{ title: '+ Добавить адрес', add: true }, { title: '+ Открыть HTML-файл', file: true }];
    list().forEach(function (b, i) {
      items.push({ title: b.name, subtitle: b.url || 'HTML-файл', url: b.url, html: b.html, index: i });
    });
    if (items.length > 2) items.push({ title: 'Удалить из списка', remove: true });

    Lampa.Select.show({
      title: 'Веб-страницы',
      items: items,
      onBack: function () { Lampa.Controller.toggle(back); },
      onSelect: function (item) {
        Lampa.Controller.toggle(back);
        if (item.file) pickFile();
        else if (item.add) {
          ask('Адрес страницы', 'https://', function (value) {
            var url = normalize(value);
            if (url && url !== 'https://') {
              var l = list();
              l.push({ name: url.replace(/^https?:\/\//i, ''), url: url });
              Lampa.Storage.set(KEY, l);
              open(url);
            } else Lampa.Controller.toggle(back);
          });
        } else if (item.remove) {
          Lampa.Select.show({
            title: 'Что удалить?',
            items: list().map(function (b, i) { return { title: b.name, index: i }; }),
            onBack: function () { menu(back); },
            onSelect: function (del) {
              var l = list();
              l.splice(del.index, 1);
              Lampa.Storage.set(KEY, l);
              menu(back);
            }
          });
        } else open(item.url, item.html);
      }
    });
  }

  function addButton() {
    var li = $('<li class="menu__item selector"><div class="menu__ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></svg></div><div class="menu__text">Веб-страницы</div></li>');
    li.on('hover:enter', function () { menu(); });
    $('.menu .menu__list').eq(0).append(li);
  }

  if (window.appready) addButton();
  else Lampa.Listener.follow('app', function (e) { if (e.type === 'ready') addButton(); });
})();
