// Probe-only wrapper copied into one generated addon, never a product module.
import { LegacyRecovery as OriginalRecovery } from './legacy-recovery-base.sys.mjs';
const ownedProfile = __OWNED_PROFILE__;
export class LegacyRecovery extends OriginalRecovery {
  constructor(instanceId, files, hash) {
    let held = false;
    const checkpoint = async stage => {
      if (held) return;
      let config;
      try { config = JSON.parse(await IOUtils.readUTF8(PathUtils.join(ownedProfile, 'maintenance-pause.json'))); }
      catch (error) { if (error?.name === 'NotFoundError') return; throw error; }
      if (Object.keys(config).sort().join(',') !== 'instanceId,stage' || config.instanceId !== instanceId ||
          !['archive-published','target-published'].includes(config.stage)) throw new Error('Invalid synthetic pause');
      if (stage !== config.stage) return;
      held = true;
      const marker = PathUtils.join(ownedProfile, 'maintenance-paused.json');
      await IOUtils.writeUTF8(marker, JSON.stringify({ stage, instanceId }), { tmpPath: marker + '.tmp', flush: true });
      // The owning probe must kill this exact profile process. No resume or
      // remote control channel is added; normal files contain no pause request.
      await new Promise(() => {});
    };
    super(instanceId, { ...files,
      async publishArchive(...args) { await files.publishArchive(...args); await checkpoint('archive-published'); },
      async replaceCurrent(...args) { await files.replaceCurrent(...args); await checkpoint('target-published'); }
    }, hash);
  }
}
