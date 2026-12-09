import streamDeck, { action, SingletonAction, type KeyDownEvent, type SendToPluginEvent } from '@elgato/streamdeck';
import { DeckClient } from './client.mjs';
type Settings = { target?: string };
const client = new DeckClient();
class CactusAction extends SingletonAction<Settings> {
  constructor(private kind: string) { super(); }
  override async onKeyDown(ev: KeyDownEvent<Settings>) {
    try { await client.request('action', { action: this.kind, ...(ev.payload.settings.target ? { target: ev.payload.settings.target } : {}) }); await ev.action.showOk(); }
    catch(error) { await ev.action.showAlert(); await streamDeck.ui.sendToPropertyInspector({ error: String(error) }); }
  }
  override async onSendToPlugin(ev: SendToPluginEvent<{ code?: string; options?: boolean; status?: boolean }, Settings>) {
    const payload = ev.payload as { code?: string; options?: boolean; status?: boolean };
    try {
      if(payload.status) { await streamDeck.ui.sendToPropertyInspector({ state: await client.status() }); return; }
      if(payload.code) { const credentials = await client.pair(payload.code); await streamDeck.settings.setGlobalSettings(credentials); await streamDeck.ui.sendToPropertyInspector({ paired: true }); }
      if(payload.options) await streamDeck.ui.sendToPropertyInspector(await client.request('options'));
    } catch(error) { await streamDeck.ui.sendToPropertyInspector({ error: String(error) }); }
  }
}
@action({ UUID: 'com.cactusstreambot.deck.clip' }) class Clip extends CactusAction { constructor() { super('clip'); } }
@action({ UUID: 'com.cactusstreambot.deck.marker' }) class Marker extends CactusAction { constructor() { super('marker'); } }
@action({ UUID: 'com.cactusstreambot.deck.shoutout' }) class Shoutout extends CactusAction { constructor() { super('shoutout'); } }
@action({ UUID: 'com.cactusstreambot.deck.sound' }) class Sound extends CactusAction { constructor() { super('sound'); } }
@action({ UUID: 'com.cactusstreambot.deck.scene' }) class Scene extends CactusAction { constructor() { super('scene'); } }
@action({ UUID: 'com.cactusstreambot.deck.action' }) class Automation extends CactusAction { constructor() { super('action'); } }
for(const handler of [new Clip(), new Marker(), new Shoutout(), new Sound(), new Scene(), new Automation()]) streamDeck.actions.registerAction(handler);
// Ab Version 3 verlangt die Bibliothek für ihr neues Einstellungs-Verhalten Stream Deck 7.1 und bricht sonst
// schon beim Verbinden ab. Das Plugin braucht es nicht; so bleibt es bei 6.9 lauffähig (start.test.mjs).
streamDeck.settings.useLegacySettingsBehavior = true;
await streamDeck.connect();
client.credentials = await streamDeck.settings.getGlobalSettings();
setInterval(() => { if(client.credentials.token) void client.request('status').catch(() => { client.base = null; }); }, 15000);
