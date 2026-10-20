import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { esc, toggle } from './dom';
import { glyph } from './icons';
import { getModals } from './Modals';
import { createPanel } from './panel';

interface LoreEntry { id: string; title: string; text: string; day: number }
interface DoneQuest { id: string; title: string; day: number }

type Tab = 'quests' | 'log' | 'lore' | 'notes';

const NOTES: Array<{ title: string; text: string }> = [
  { title: 'Water before food', text: 'Thirst drains faster in the midday heat. Coconuts give both food and water; the waterfall lagoon is fresh.' },
  { title: 'Cook what you catch', text: 'Raw fish, crab and boar meat can make you sick. Cook them at a campfire for far more nourishment.' },
  { title: 'Fire is safety', text: 'Night stalkers keep their distance from campfires and lit torches. A campfire also marks where you wake after a fall.' },
  { title: 'Save your breath', text: 'Sprinting, swimming and swinging tools use stamina. It returns when you rest.' },
  { title: 'Read the land', text: 'The volcano is visible from almost everywhere. Use it and the compass to find your way back to camp.' },
  { title: 'The sea is wide', text: 'Lighthouse Rock sits beyond the reef to the south-west. You will need a raft to reach it.' },
];

/** Quest log, collected lore and survival notes (J). */
export class Journal implements System {
  readonly name = 'journal';
  private ctx!: GameContext;
  private nav!: HTMLElement;
  private page!: HTMLElement;
  private tab: Tab = 'quests';
  private lore: LoreEntry[] = [];
  private done: DoneQuest[] = [];
  private log: LoreEntry[] = [];
  private unread = 0;
  private unreadLog = 0;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const { root, body } = createPanel(ctx, 'journal', 'tb-journal');
    body.innerHTML = `
      <aside class="tb-jnav">
        <h2>Journal</h2>
        <button type="button" data-tab="quests">${glyph('diamond')}<span>Quests</span></button>
        <button type="button" data-tab="log">${glyph('scroll')}<span>Log</span><em></em></button>
        <button type="button" data-tab="lore">${glyph('scroll')}<span>Lore</span><em></em></button>
        <button type="button" data-tab="notes">${glyph('compass')}<span>Field notes</span></button>
      </aside>
      <article class="tb-jpage"></article>`;
    this.nav = body.querySelector('.tb-jnav')!;
    this.page = body.querySelector('.tb-jpage')!;
    this.nav.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]')?.dataset.tab as Tab | undefined;
      if (t) this.setTab(t);
    });

    const ev = ctx.events;
    ev.on('lore:found', ({ id, title, text }) => {
      if (this.lore.some((l) => l.id === id)) return;
      this.lore.push({ id, title, text, day: ctx.state.time.day });
      this.unread++;
      if (getModals(ctx).isOpen('journal')) this.render();
    });
    ev.on('log:entry', ({ id, title, text }) => {
      if (this.log.some((l) => l.id === id)) return;
      this.log.push({ id, title, text, day: ctx.state.time.day });
      this.unreadLog++;
      if (getModals(ctx).isOpen('journal')) this.render();
    });
    ev.on('quest:completed', ({ id, title }) => {
      if (this.done.some((q) => q.id === id)) return;
      this.done.push({ id, title, day: ctx.state.time.day });
      if (getModals(ctx).isOpen('journal')) this.render();
    });

    ev.on('game:loaded', ({ fresh }) => {
      if (!fresh) return;
      this.lore = [];
      this.done = [];
      this.log = [];
      this.unread = 0;
      this.unreadLog = 0;
      if (getModals(ctx).isOpen('journal')) this.render();
    });

    getModals(ctx).register({
      id: 'journal', kind: 'panel', action: 'journal',
      show: () => { this.render(); root.classList.add('show'); },
      hide: () => root.classList.remove('show'),
    });
  }

  private setTab(t: Tab): void {
    this.tab = t;
    if (t === 'lore') this.unread = 0;
    if (t === 'log') this.unreadLog = 0;
    this.render();
  }

  private render(): void {
    this.nav.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => toggle(b, 'on', b.dataset.tab === this.tab));
    const badge = this.nav.querySelector<HTMLElement>('[data-tab="lore"] em')!;
    if (this.tab === 'lore') this.unread = 0;
    if (this.tab === 'log') this.unreadLog = 0;
    badge.textContent = this.unread ? String(this.unread) : '';
    this.nav.querySelector<HTMLElement>('[data-tab="log"] em')!.textContent = this.unreadLog ? String(this.unreadLog) : '';
    if (this.tab === 'quests') this.page.innerHTML = this.questsHtml();
    else if (this.tab === 'log') this.page.innerHTML = this.logHtml();
    else if (this.tab === 'lore') this.page.innerHTML = this.loreHtml();
    else this.page.innerHTML = this.notesHtml();
    this.page.scrollTop = 0;
  }

  private questsHtml(): string {
    const q = this.ctx.state.quest;
    let pips = '';
    for (let i = 0; i < 3; i++) pips += `<i class="${i < q.shards ? 'on' : ''}">${glyph('shard')}</i>`;
    const done = this.done.length
      ? this.done.slice().reverse().map((d) => `<li>${glyph('check')}<span>${esc(d.title)}</span><time>Day ${d.day}</time></li>`).join('')
      : '<li class="empty">Completed quests are recorded here.</li>';
    return `
      <div class="tb-jhead"><div class="tb-eyebrow">Current quest</div></div>
      <div class="tb-jquest">
        <h3>${esc(q.title)}</h3>
        <p>${esc(q.objective)}</p>
        <div class="tb-jshards">${pips}<span>${q.shards} of 3 Sun Shards recovered</span></div>
      </div>
      <div class="tb-jhead"><div class="tb-eyebrow">Completed</div></div>
      <ul class="tb-jdone">${done}</ul>`;
  }

  private loreHtml(): string {
    if (!this.lore.length) {
      return `<div class="tb-jempty">${glyph('scroll')}<h3>No inscriptions yet</h3>
        <p>Carved tablets and relics you read are copied here. The old stones west of the volcano are a good place to start.</p></div>`;
    }
    return `<div class="tb-jhead"><div class="tb-eyebrow">${this.lore.length} ${this.lore.length === 1 ? 'entry' : 'entries'}</div></div>` +
      this.lore.map((l) => `<section class="tb-jlore"><header><h3>${esc(l.title)}</h3><time>Day ${l.day}</time></header><p>${esc(l.text)}</p></section>`).join('');
  }

  private logHtml(): string {
    if (!this.log.length) {
      return `<div class="tb-jempty">${glyph('scroll')}<h3>Nothing written yet</h3>
        <p>Your own thoughts, and whatever you find of your mother\u2019s, are kept here as the days go by.</p></div>`;
    }
    return `<div class="tb-jhead"><div class="tb-eyebrow">Wren Calloway\u2019s log</div></div>` +
      this.log.map((l) => `<section class="tb-jlore"><header><h3>${esc(l.title)}</h3><time>Day ${l.day}</time></header><p>${esc(l.text)}</p></section>`).join('');
  }

  private notesHtml(): string {
    return `<div class="tb-jhead"><div class="tb-eyebrow">Survival notes</div></div>
      <div class="tb-jnotes">${NOTES.map((n) => `<section><h3>${esc(n.title)}</h3><p>${esc(n.text)}</p></section>`).join('')}</div>`;
  }

  save(): unknown {
    return { lore: this.lore, done: this.done, log: this.log };
  }

  load(data: unknown): void {
    const d = data as { lore?: LoreEntry[]; done?: DoneQuest[]; log?: LoreEntry[] } | null;
    this.lore = Array.isArray(d?.lore) ? d!.lore : [];
    this.done = Array.isArray(d?.done) ? d!.done : [];
    this.log = Array.isArray(d?.log) ? d!.log : [];
    this.unread = 0;
    this.unreadLog = 0;
  }
}
