zmp-service-title = Service Status
zmp-loaded = Companion plugin: loaded
zmp-service-enabled =
    .label = Enable MCP Service
zmp-service-note = This setting is saved. Turning the service off stops the local interface and keeps existing authorizations. New profiles start off.
zmp-not-listening = Local interface: stopped
zmp-reading =
    .label = Allow Reads for This Session
zmp-pause-note = Pausing keeps saved authorizations and leaves the enabled interface listening. Reloading restores reading only if the service is enabled.
zmp-sources-title = Data Sources
zmp-tracker-label =
    .value = Citation Tracker:
zmp-library-label =
    .value = Zotero Library:
zmp-off =
    .label = Off
zmp-read =
    .label = Read Only
zmp-sources-note = Sources start off. Changes never expand existing client approvals.
zmp-connections-title = Client Connections
zmp-open =
    .label = Start Pairing (2 Minutes)
zmp-close =
    .label = Close Pairing
zmp-review =
    .label = Review Pairing Request…
zmp-pair-closed = Pairing is closed.
zmp-pair-open = Waiting for a setup assistant to request pairing.
zmp-pair-waiting = A request is waiting for your review.
zmp-pair-approved = Approved; waiting for secure credential storage.
zmp-pair-pending = Waiting for the client to activate its saved credential.
zmp-disclosure = The client may send returned data to its AI service. Revoking access cannot recall data already returned.
zmp-replace-note = If a credential is lost or may have leaked, revoke the old connection first, then pair again with the setup assistant. Removing client configuration alone does not revoke access.
zmp-empty = No authorized or pending clients.
zmp-client-active = Authorized · { $id }
zmp-client-pending = Not activated · { $id }
zmp-client-no-scopes = All previously granted sources are currently off.
zmp-revoke =
    .label = Revoke
zmp-saved = Updated.
zmp-error = Could not complete the action. Check the service state and try again.
zmp-expired = This request expired or its permissions changed. Close it and pair again.
zmp-confirm-title =
    .title = Review Zotero MCP Pairing
zmp-revoke-title =
    .title = Revoke Zotero MCP Connection
zmp-confirm-note = Compare this code with your setup assistant, then approve only the frozen sources below. The client name alone is not proof of identity.
zmp-revoke-note = This stops future reads and cancels current reads for this client. It does not remove data already returned.
zmp-client-name = Client:
zmp-code = Verification code:
zmp-frozen-sources = Frozen read-only scope:
zmp-approve =
    .label = Approve This Request
zmp-cancel =
    .label = Cancel
zmp-history-title = Inactive connection records
zmp-history-note = Pause reading to review and remove inactive connection records individually. Active connections are not listed here.
zmp-history-empty = No records to remove.
zmp-history-review =
    .label = Remove record…
zmp-source-status-ready = Source available. Reading also requires this client's approved source binding.
zmp-source-status-unavailable = Source unavailable. Existing approvals are retained; no records can currently be read from this source.
zmp-source-status-corrupt = Source state is corrupt. Reading is refused; inspect the source before retrying.
zmp-source-status-recovery-required = Source recovery is required. Reading is refused; recover the source before retrying.
zmp-source-status-error = Source status could not be confirmed. Reading must not be assumed available.
zmp-source-status-unknown = Source status unknown. Availability has not been confirmed.
zmp-source-status-service-off = Service off. No client can read, even with an existing approval.
zmp-source-status-off = Source access off. Existing client approval does not enable reading.
zmp-source-status-paused = Reading paused. Source permissions and client approvals are retained.
zmp-state-unknown = Current state unknown.
zmp-view-error = Could not load the current settings state. Controls are locked and previous status is hidden. Reload the test plugin if this persists.
zmp-source-status-interface-ready = Read interface registered. Record health is checked only during authorized reads.
zmp-tracker-read-service-enabled =
    .label = Enable MCP Service
zmp-tracker-read-reading =
    .label = Allow Reads for This Session
zmp-tracker-read-listening = Local interface: listening for authenticated requests
zmp-tracker-read-client-scopes = Allowed sources: { $sources }
zmp-tracker-read-history-unavailable = History archival is not connected in this mode. Revoked and invalid connections remain unusable.
zmp-tracker-read-service-error = The service configuration or local interface could not be confirmed. The interface is stopped. Reload the MCP plugin to check saved settings before retrying.
zmp-tracker-read-store-error = Settings could not be saved. Reads are paused; reload the MCP plugin before retrying.
zmp-tracker-read-label =
    .value = Citation Tracker:
zmp-source-tracker-read = Citation Tracker: records, details and saved citation relationships (read only)
zmp-library-read-note = Local read-only sources. Access requires an enabled service, an enabled source and a separately approved client.
zmp-library-read-label =
    .value = Zotero Library:
zmp-library-read-sources-note = Sources start off. Changes never expand existing client approvals. Library runs independently of Citation Tracker.
zmp-source-library-read = Zotero Library: approved libraries and content (read only)
zmp-library-scope-note = Library Scope — Your personal library is selected initially. Choose each group explicitly; new groups are never added automatically.
zmp-library-notes =
    .label = Include notes and annotations
zmp-library-text =
    .label = Include local attachment text
zmp-library-content-note = Metadata and attachment lists are included. Notes, annotations and attachment text start off. Missing files are not downloaded. Broader access requires a new client approval.
zmp-library-client-scope = Approved sources: { $sources }. Library approval: { $libraries }. Notes/annotations: { $notes ->
    [1] allowed
   *[other] off
    }. Attachment text: { $text ->
    [1] allowed
   *[other] off
    }. Current source restrictions also apply.
zmp-library-confirm-scope = Libraries: { $libraries }. Notes and annotations: { $notes ->
    [1] allowed
   *[other] off
    }. Attachment text: { $text ->
    [1] allowed
   *[other] off
    }.

zmp-note-pending = Note changes awaiting review
zmp-client-write =
    .label = Allow note writes
zmp-client-write-stale = Write scope changed. Turn note writes off and back on to use the current scope.
zmp-client-write-unavailable = Note writes are unavailable under the current service or Library settings.
zmp-client-write-limit = The note write grant limit is full. Revoke an old writer connection to free a grant.
zmp-client-never-used = No use this session
zmp-client-last-used = Last used: { $time }
zmp-local-access-note = Access requires an enabled service, an enabled source and a separately approved client. Each note change also requires confirmation in Zotero.
zmp-local-service-note = This setting is saved. Turning the service off stops the local interface and keeps existing authorizations. New profiles start off.
zmp-note-instructions = Select a request to review its complete text and version. Manage note write access on each client row.
zmp-note-confirm-title =
    .title = Review note change
zmp-note-confirm-warning = Check the client, target, complete before/after text and version. Confirming allows only this change for two minutes. Unknown outcomes cannot be retried; inspect Zotero manually. No automatic undo is provided.
zmp-state-changed = The request expired, changed or is no longer allowed. Prepare a new preview.
