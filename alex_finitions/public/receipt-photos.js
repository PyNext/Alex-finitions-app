'use strict';

const receipts = document.querySelector('[data-receipt-photos]');
if (receipts) {
  const list = receipts.querySelector('[data-receipt-selected]');
  receipts.addEventListener('change', (event) => {
    const input = event.target;
    if (!input.matches('[data-receipt-pick] input[type="file"]') || !input.files.length) return;
    // Keep the selected file inputs in the form and provide a fresh picker,
    // so taking a second photo on iPhone does not replace the first one.
    const picker = input.cloneNode();
    picker.value = '';
    input.after(picker);
    input.hidden = true;
    const row = document.createElement('li');
    const names = document.createElement('span');
    names.textContent = Array.from(input.files, file => file.name).join(', ');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary';
    remove.textContent = 'Retirer';
    remove.addEventListener('click', () => {
      input.remove();
      row.remove();
      list.hidden = !list.children.length;
    });
    row.append(names, remove);
    list.append(row);
    list.hidden = false;
  });
}
