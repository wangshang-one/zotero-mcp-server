// Probe-only adapter; copied into one generated addon with an explicit crash mode.
import { maintainHostHistory as original } from './host-maintenance-base.sys.mjs';
const ownedProfile = __OWNED_PROFILE__;
export async function maintainHostHistory(current, selected, files, hash, expectedPlanId) {
  let held = false;
  const checkpoint = async stage => {
    if (held || expectedPlanId === undefined) return;
    let config;
    try { config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(ownedProfile, 'maintenance-pause.json'))); }
    catch (error) { if (error?.name === 'NotFoundError') return; throw error; }
    if (Object.keys(config).sort().join(',') !== 'instanceId,stage' || config.instanceId !== current.instanceId ||
        !['archive-published','target-published'].includes(config.stage)) throw new Error('Invalid synthetic pause');
    if (stage !== config.stage) return;
    held = true;
    const marker = PathUtils.join(ownedProfile, 'maintenance-paused.json');
    await IOUtils.writeUTF8(marker, JSON.stringify({ stage, instanceId: current.instanceId }), { tmpPath: marker + '.tmp', flush: true });
    // Hold the real authority queue before its in-memory state update. Only the
    // owning probe terminates the exact profile process; there is no resume API.
    await new Promise(() => {});
  };
  return original(current, selected, { ...files,
    async publishArchive(...args) { await files.publishArchive(...args); await checkpoint('archive-published'); },
    async replaceCurrent(...args) { await files.replaceCurrent(...args); await checkpoint('target-published'); }
  }, hash, expectedPlanId);
}
