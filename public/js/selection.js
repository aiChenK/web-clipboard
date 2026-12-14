// 只保存当前视图的 ID，Set 的插入顺序即用户的勾选顺序。
export class MessageSelection {
  constructor(viewKey) {
    this.viewKey = viewKey;
    this.ids = new Set();
  }

  toggle(id) {
    if (!this.ids.delete(id)) this.ids.add(id);
  }

  reconcile(list) {
    const index = new Map(list.map((message) => [message.id, message]));
    const messages = [];
    for (const id of this.ids) {
      const message = index.get(id);
      if (message) messages.push(message);
    }
    const missing = messages.length !== this.ids.size;
    if (missing) this.ids = new Set(messages.map(({ id }) => id));
    return { messages, missing };
  }
}
