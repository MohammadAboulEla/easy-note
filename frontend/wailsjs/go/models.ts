export namespace ai {
	
	export class TweakRequest {
	    id: string;
	    action: string;
	    prompt: string;
	    text: string;
	    systemPrompt: string;
	    tone: string;
	    language: string;
	    verbosity: string;
	    temperature: number;
	    preserveMarkdown: boolean;
	
	    static createFrom(source: any = {}) {
	        return new TweakRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.action = source["action"];
	        this.prompt = source["prompt"];
	        this.text = source["text"];
	        this.systemPrompt = source["systemPrompt"];
	        this.tone = source["tone"];
	        this.language = source["language"];
	        this.verbosity = source["verbosity"];
	        this.temperature = source["temperature"];
	        this.preserveMarkdown = source["preserveMarkdown"];
	    }
	}

}

export namespace main {
	
	export class VersionInfo {
	    version: string;
	    build: string;
	
	    static createFrom(source: any = {}) {
	        return new VersionInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.version = source["version"];
	        this.build = source["build"];
	    }
	}

}

export namespace settings {
	
	export class AiCommand {
	    id: string;
	    label: string;
	    instruction: string;
	
	    static createFrom(source: any = {}) {
	        return new AiCommand(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.label = source["label"];
	        this.instruction = source["instruction"];
	    }
	}
	export class AiBehavior {
	    systemPrompt: string;
	    tone: string;
	    language: string;
	    verbosity: string;
	    temperature: number;
	    preserveMarkdown: boolean;
	    aiOverlayFixed: boolean;
	    aiFlipAbove: boolean;
	    commands: AiCommand[];
	
	    static createFrom(source: any = {}) {
	        return new AiBehavior(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.systemPrompt = source["systemPrompt"];
	        this.tone = source["tone"];
	        this.language = source["language"];
	        this.verbosity = source["verbosity"];
	        this.temperature = source["temperature"];
	        this.preserveMarkdown = source["preserveMarkdown"];
	        this.aiOverlayFixed = source["aiOverlayFixed"];
	        this.aiFlipAbove = source["aiFlipAbove"];
	        this.commands = this.convertValues(source["commands"], AiCommand);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class ApiConfig {
	    provider: string;
	    apiKey: string;
	    baseURL: string;
	    model: string;
	    stream: boolean;
	    useEnvKey: boolean;
	    envVar: string;
	
	    static createFrom(source: any = {}) {
	        return new ApiConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.provider = source["provider"];
	        this.apiKey = source["apiKey"];
	        this.baseURL = source["baseURL"];
	        this.model = source["model"];
	        this.stream = source["stream"];
	        this.useEnvKey = source["useEnvKey"];
	        this.envVar = source["envVar"];
	    }
	}
	export class Appearance {
	    accent: string;
	    pageBg: string;
	    inkColor: string;
	    aiBubbleBg: string;
	    contentWidth: number;
	    font: string;
	    customFont: string;
	    uiFont: string;
	    uiCustomFont: string;
	    editorFont: string;
	    editorCustomFont: string;
	    previewFont: string;
	    previewCustomFont: string;
	    previewColoring: boolean;
	    fontSize: number;
	    lineSpacing: number;
	
	    static createFrom(source: any = {}) {
	        return new Appearance(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.accent = source["accent"];
	        this.pageBg = source["pageBg"];
	        this.inkColor = source["inkColor"];
	        this.aiBubbleBg = source["aiBubbleBg"];
	        this.contentWidth = source["contentWidth"];
	        this.font = source["font"];
	        this.customFont = source["customFont"];
	        this.uiFont = source["uiFont"];
	        this.uiCustomFont = source["uiCustomFont"];
	        this.editorFont = source["editorFont"];
	        this.editorCustomFont = source["editorCustomFont"];
	        this.previewFont = source["previewFont"];
	        this.previewCustomFont = source["previewCustomFont"];
	        this.previewColoring = source["previewColoring"];
	        this.fontSize = source["fontSize"];
	        this.lineSpacing = source["lineSpacing"];
	    }
	}
	export class UpdateSettings {
	    autoCheck: boolean;
	    skippedVersion?: string;
	    lastCheckedAt?: string;
	    etag?: string;
	
	    static createFrom(source: any = {}) {
	        return new UpdateSettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.autoCheck = source["autoCheck"];
	        this.skippedVersion = source["skippedVersion"];
	        this.lastCheckedAt = source["lastCheckedAt"];
	        this.etag = source["etag"];
	    }
	}
	export class Settings {
	    theme: string;
	    dir: string;
	    layout: string;
	    vaultPath: string;
	    recentFiles: string[];
	    recentVaults: string[];
	    appearance: Appearance;
	    api: ApiConfig;
	    ai: AiBehavior;
	    update: UpdateSettings;
	
	    static createFrom(source: any = {}) {
	        return new Settings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.theme = source["theme"];
	        this.dir = source["dir"];
	        this.layout = source["layout"];
	        this.vaultPath = source["vaultPath"];
	        this.recentFiles = source["recentFiles"];
	        this.recentVaults = source["recentVaults"];
	        this.appearance = this.convertValues(source["appearance"], Appearance);
	        this.api = this.convertValues(source["api"], ApiConfig);
	        this.ai = this.convertValues(source["ai"], AiBehavior);
	        this.update = this.convertValues(source["update"], UpdateSettings);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

}

export namespace updater {
	
	export class Status {
	    state: string;
	    currentVersion: string;
	    latestVersion: string;
	    tagName: string;
	    releaseName: string;
	    releaseNotes: string;
	    releaseUrl: string;
	    publishedAt: string;
	    assetName: string;
	    assetUrl: string;
	    assetSize: number;
	    assetSha256: string;
	    progress: number;
	    downloadedBytes: number;
	    totalBytes: number;
	    lastCheckedAt: string;
	    writable: boolean;
	    error: string;
	    updatedFrom: string;
	
	    static createFrom(source: any = {}) {
	        return new Status(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.state = source["state"];
	        this.currentVersion = source["currentVersion"];
	        this.latestVersion = source["latestVersion"];
	        this.tagName = source["tagName"];
	        this.releaseName = source["releaseName"];
	        this.releaseNotes = source["releaseNotes"];
	        this.releaseUrl = source["releaseUrl"];
	        this.publishedAt = source["publishedAt"];
	        this.assetName = source["assetName"];
	        this.assetUrl = source["assetUrl"];
	        this.assetSize = source["assetSize"];
	        this.assetSha256 = source["assetSha256"];
	        this.progress = source["progress"];
	        this.downloadedBytes = source["downloadedBytes"];
	        this.totalBytes = source["totalBytes"];
	        this.lastCheckedAt = source["lastCheckedAt"];
	        this.writable = source["writable"];
	        this.error = source["error"];
	        this.updatedFrom = source["updatedFrom"];
	    }
	}

}

export namespace vault {
	
	export class AddToVaultRequest {
	    sourceId: string;
	    destDir: string;
	    body: string;
	    move: boolean;
	
	    static createFrom(source: any = {}) {
	        return new AddToVaultRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.sourceId = source["sourceId"];
	        this.destDir = source["destDir"];
	        this.body = source["body"];
	        this.move = source["move"];
	    }
	}
	export class Folder {
	    id: string;
	    name: string;
	    parentId: string;
	    linked?: boolean;
	    path?: string;
	
	    static createFrom(source: any = {}) {
	        return new Folder(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.parentId = source["parentId"];
	        this.linked = source["linked"];
	        this.path = source["path"];
	    }
	}
	export class Note {
	    id: string;
	    title: string;
	    body: string;
	    folderId: string;
	    createdAt: number;
	    updatedAt: number;
	    linked?: boolean;
	    path?: string;
	    hash?: string;
	    loaded: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Note(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.title = source["title"];
	        this.body = source["body"];
	        this.folderId = source["folderId"];
	        this.createdAt = source["createdAt"];
	        this.updatedAt = source["updatedAt"];
	        this.linked = source["linked"];
	        this.path = source["path"];
	        this.hash = source["hash"];
	        this.loaded = source["loaded"];
	    }
	}
	export class VaultDir {
	    path: string;
	    relPath: string;
	    label: string;
	
	    static createFrom(source: any = {}) {
	        return new VaultDir(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.relPath = source["relPath"];
	        this.label = source["label"];
	    }
	}
	export class Workspace {
	    folders: Folder[];
	    notes: Note[];
	    vaultPath: string;
	    recentFiles: string[];
	    recentVaults: string[];
	    vaultCandidates?: string[];
	
	    static createFrom(source: any = {}) {
	        return new Workspace(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.folders = this.convertValues(source["folders"], Folder);
	        this.notes = this.convertValues(source["notes"], Note);
	        this.vaultPath = source["vaultPath"];
	        this.recentFiles = source["recentFiles"];
	        this.recentVaults = source["recentVaults"];
	        this.vaultCandidates = source["vaultCandidates"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

}

