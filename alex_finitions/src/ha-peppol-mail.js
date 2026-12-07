'use strict';

const SENDER = 'noreply@octopus.be';
const RETRY = 30000;
function mailbox(options, supervisorToken) {
  const value = typeof options.octopus_mailbox === 'string' ? options.octopus_mailbox.trim().toLowerCase() : '';
  return supervisorToken && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value) ? value : '';
}
function signalKey(message, username) {
  const event = message?.variables?.trigger?.event;
  const data = event?.data;
  if (event?.event_type !== 'imap_content' || data?.initial !== false ||
      String(data.username||'').trim().toLowerCase() !== username ||
      String(data.sender||'').trim().toLowerCase() !== SENDER ||
      typeof data.subject !== 'string' || !/\bun nouveau document peppol\.?\s*$/iu.test(data.subject) ||
      typeof data.entry_id !== 'string' || !/^[a-z0-9]{1,64}$/i.test(data.entry_id) ||
      !/^\d{1,20}$/.test(String(data.uid))) return '';
  return data.entry_id + ':' + data.uid;
}

function createPeppolMail({ username, connect, onSignal }) {
  let socket, timer, pending, listening = false, running = false;
  const seen = new Set();
  function receive(message) {
    if (!running) return;
    const key = signalKey(message,username);
    if (!key || seen.has(key)) return;
    seen.add(key);
    if (seen.size>256) seen.delete(seen.values().next().value);
    onSignal();
  }
  async function check() {
    if (!socket?.alive) {
      listening = false;
      socket = await connect();
      if (!running) { socket.close(); return; }
      await socket.command({type:'subscribe_trigger',trigger:{
        platform:'event',event_type:'imap_content',event_data:{username,sender:SENDER},
      }},receive);
      listening = true;
    } else await socket.command({type:'ping'});
  }
  function ensure() {
    if (!running) return Promise.resolve();
    if (!pending) pending = check().catch(() => { listening=false; socket?.close(); })
      .finally(() => { pending=null; });
    return pending;
  }
  return {
    start() {
      if (!username || running) return;
      running=true; void ensure();
      timer=setInterval(ensure,RETRY);
      timer.unref();
    },
    ensure,
    stop() { running=false; listening=false; clearInterval(timer); socket?.close(); },
    listening: () => Boolean(listening && socket?.alive),
  };
}
module.exports={mailbox,signalKey,createPeppolMail};
