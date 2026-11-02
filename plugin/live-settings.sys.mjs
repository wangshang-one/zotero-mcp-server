/** Native preferences registration for the local product, not a test driver. */
const {classes:Cc,interfaces:Ci}=Components;
export async function registerLiveSettings(rootURI,backend,connection){
  const resource=Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsIResProtocolHandler);resource.setSubstitution('zotero-mcp-library-read',Services.io.newURI(rootURI));
  const startup=Cc['@mozilla.org/addons/addon-manager-startup;1'].getService(Ci.amIAddonManagerStartup),chrome=startup.registerChrome(Services.io.newURI(rootURI+'manifest.json'),[['content','zotero-mcp-library-read',rootURI]]),disposers=new Set();let pane;
  const dispose=()=>{for(const remove of disposers)remove();disposers.clear();delete Zotero.__mcpTrackerSettings;if(pane)Zotero.PreferencePanes.unregister(pane);chrome.destruct();resource.setSubstitution('zotero-mcp-library-read',null);};
  try{const {mountPreferences}=ChromeUtils.importESModule('resource://zotero-mcp-library-read/settings-ui.sys.mjs');
    Zotero.__mcpTrackerSettings={attach(window){const remove=mountPreferences(window,backend,'chrome://zotero-mcp-library-read/content/ui/confirmation.xhtml',()=>disposers.delete(remove),'library-read-v5');disposers.add(remove);
      const doc=window.document,paragraph=doc.createElementNS('http://www.w3.org/1999/xhtml','p');paragraph.textContent='127.0.0.1:'+connection.port+' · '+connection.instanceId;paragraph.style.userSelect='text';doc.getElementById('zmp-settings').prepend(paragraph);}};
    pane=await Zotero.PreferencePanes.register({pluginID:'zotero-mcp-server@wangshang-one',id:'zotero-mcp-read-preferences',label:'Zotero MCP Server',src:rootURI+'ui/preferences.xhtml',image:'chrome://zotero/skin/20/universal/cog.svg'});return dispose;
  }catch(error){dispose();throw error;}
}
