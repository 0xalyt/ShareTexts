// CSP-safe print trigger for printable guide cards (no inline event handlers).
(function () {
  var buttons = document.querySelectorAll('[data-print-card]');
  for (var i = 0; i < buttons.length; i++) {
    buttons[i].addEventListener('click', function () {
      window.print();
    });
  }
})();
