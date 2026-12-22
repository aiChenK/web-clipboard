const DISPLAY_NAME_MAX_LENGTH = 32;

export function bindDisplayNameCounter(input, submit) {
  const counter = document.querySelector(`output[for="${input.id}"]`);
  function update() {
    // maxlength 按 UTF-16 码元计数，这里与服务端一样按 Unicode 码点计数。
    const length = [...input.value.trim()].length;
    const tooLong = length > DISPLAY_NAME_MAX_LENGTH;
    counter.textContent = `${length} / ${DISPLAY_NAME_MAX_LENGTH}${tooLong ? ' 已超限' : ''}`;
    counter.classList.toggle('over-limit', tooLong);
    input.setAttribute('aria-invalid', String(tooLong));
    submit.disabled = tooLong;
  }
  input.addEventListener('input', update);
  update();
  return update;
}

export function bindDisplayNameDialog(dialog, save) {
  const form = dialog.querySelector('form');
  const input = form.elements.displayName;
  const submit = form.querySelector('[type="submit"]');
  const cancel = form.querySelector('[type="button"]');
  const target = form.querySelector('#display-name-user');
  const error = form.querySelector('[role="alert"]');
  const updateCounter = bindDisplayNameCounter(input, submit);

  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => {
    if (cancel.disabled) event.preventDefault();
  });
  input.addEventListener('keydown', (event) => {
    // 部分输入法确认候选词时已结束组合态，仍会发出 229。
    if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault();
  });
  input.addEventListener('input', () => { error.textContent = ''; });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    error.textContent = '';
    input.readOnly = cancel.disabled = submit.disabled = true;
    try {
      await save(input.value.trim(), target.textContent);
      dialog.close();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      input.readOnly = cancel.disabled = submit.disabled = false;
    }
  });

  return (userId, displayName) => {
    target.textContent = userId;
    input.value = displayName;
    error.textContent = '';
    updateCounter();
    dialog.showModal();
  };
}
