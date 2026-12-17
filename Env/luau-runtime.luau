-- Arena Env's Luau execution backend. This is a partial behavioral recorder,
-- not Roblox: proxy results and instance/service values are simulated.
-- __arena_target is compiled separately by the host; target source is never
-- interpolated into this recorder or given host callbacks.
local target = __arena_target
local base64Encode, base64Decode
local compileDynamic = __arena_compile
local profileName = __arena_profile_name or "default"
local syntheticPlayerCount = __arena_player_count or 1
local schedulerMode = __arena_scheduler or "immediate"
local clockStep = __arena_clock_step or 0.05
local clockEpoch = __arena_epoch or 1700000000
local traceMode = __arena_trace == true
local virtualTime = 0
local debugInfo = debug.info
local validUtf8 = utf8.len
local base = getfenv(0)
-- Typed observations are accumulated first; rendering is a separate step.
local events = {}
local callbacks = {}
local byteCount = 0
local truncated = false
local snapshotLimited = false
local callbackLimited = false
local schedulerLimited = false
local taskErrors = 0
local taskYielded = false
local missingFontMetrics = false
local curveLimited = false
local nameLoggerEntries = 0
local nameLoggerLimited = false
-- How many times the target passed source to a loader. A run whose count is zero and
-- whose file asks about its client is the one worth retrying with another identity.
local capturedSources = 0
local capturedDynamicSources, remoteLoadAttempts, truncatedDynamicSources = 0, 0, 0
local instanceLimited = false
local fabricatedServices, fabricatedClasses, fabricatedMembers = 0, 0, 0
local targetRunning = false
local trackedCount = 0
local runStatus = "completed"
local runError = ""
local maxBytes = traceMode and 1536 * 1024 or 6 * 1024 * 1024
local proxyInfo = setmetatable({}, {__mode = "k"})
local counter = 0
local serviceCache = {}
local httpResults = {}
local httpCounter = 0
-- Loop and recursion budgets. The host kills a non-yielding target on a wall
-- clock, which loses the whole trace; these counters stop the common
-- self-retrying guard and runaway recursion first, so the run reports a clear
-- "budget" result with the observations collected so far. They are not a
-- sandbox and do not detect every infinite loop.
local loopBudget = __arena_loop_budget
if type(loopBudget) ~= "number" or loopBudget <= 0 then loopBudget = 500000 end
loopBudget = math.floor(math.min(loopBudget, 50000000))
local loopUsed = 0
local loopCut = false
local cutoffReason = ""
local function guard()
    loopUsed += 1
    if loopUsed > loopBudget then
        loopCut = true
        cutoffReason = "loop-budget"
        error("Arena Env: simulated loop budget exhausted after " .. tostring(loopBudget) .. " iterations; the target was stopped", 0)
    end
    if truncated then
        loopCut = true
        cutoffReason = "output-limit"
        error("Arena Env: output limit reached; the target was stopped", 0)
    end
end
local function noteCutoff(reason)
    if loopCut then return end
    loopCut = true
    cutoffReason = reason
end
local function render(event)
    if event.kind == "call" then return "local " .. event.name .. " = " .. event.path .. "(" .. event.args .. ")" .. event.note end
    if event.kind == "set" then return event.path .. " = " .. event.value end
    if event.kind == "invoke" then return event.name .. "(" .. event.args .. ")" end
    if event.kind == "return" then return "return " .. event.values end
    return event.text
end
local function record(event)
    if truncated then return end
    local line = render(event)
    if byteCount + #line + 1 > maxBytes or #events >= 20000 then
        truncated = true
        events[#events + 1] = {kind="note", text="-- Arena Env: output or event limit reached; trace incomplete", sequence=#events + 1, time=virtualTime}
        return
    end
    byteCount += #line + 1
    event.sequence = #events + 1
    event.time = virtualTime
    events[#events + 1] = event
end
local function emit(line) record({kind="line", text=line}) end
-- Structured events also carry a small typed shape so a consumer can tell a
-- number from a string without re-parsing the rendered expression. It is a
-- summary of the rendered arguments, not a lossless snapshot.
local function shapeOf(value)
    local info = proxyInfo[value]
    if info then
        if info.valueObject and info.class then return info.class end
        if info.class then return "Instance:" .. info.class end
        return "proxy"
    end
    local kind = type(value)
    if kind == "string" then
        local n = #value
        return "string:" .. (n > 64 and ("64+" .. n) or tostring(n))
    end
    return kind
end
local function emitCall(name, path, args, note, shape)
    record({kind="call", name=name, path=path, args=args, note=note, shape=shape}) end
local function emitSet(path, value, shape) record({kind="set", path=path, value=value, shape=shape}) end
local function quote(s)
    local escaped = string.gsub(s, '[%z\1-\31\127\\"]', function(c)
        if c == '"' then return '\\"' end
        if c == "\\" then return "\\\\" end
        if c == "\n" then return "\\n" end
        if c == "\r" then return "\\r" end
        if c == "\t" then return "\\t" end
        return string.format("\\%03d", string.byte(c))
    end)
    return '"' .. escaped .. '"'
end
local function number(n)
    if n ~= n then return "0/0" end
    if n == math.huge then return "math.huge" end
    if n == -math.huge then return "-math.huge" end
    if n == 0 and 1/n == -math.huge then return "-0.0" end
    return string.format("%.17g", n)
end
-- Numeric curve results are useful for comparing a simulation with a real
-- client. Keep them as clearly labelled observations, never as recovered code.
local function recordCurveSample(name, t, values, count)
    if not traceMode then return end
    local parts = {}
    for i=1,count do parts[i] = values[i] == nil and "nil" or number(values[i]) end
    local result = table.concat(parts, ", ")
    record({kind="curve_sample", name=name, args=number(t), values=result,
        text="-- Arena Env: simulated " .. name .. " at " .. number(t) .. " => " .. result})
end
local function staticSourceComment(fn)
    local ok, sourceName, line = pcall(debugInfo, fn, "sl")
    if not ok or sourceName ~= "target" then return "" end
    local text = __arena_callback_map[line]
    if not text then return "" end
    local equals = "="
    while string.find(text, "]" .. equals .. "]", 1, true) do equals ..= "=" end
    return " --[" .. equals .. "[ Arena Env: exact static callback source; upvalues may be unresolved; not executed\n" .. text .. "\n]" .. equals .. "]"
end
local serialize
local function scalar(v)
    local info = proxyInfo[v]
    if info then return info.path end
    local kind = type(v)
    if kind == "nil" then return "nil" end
    if kind == "boolean" then return v and "true" or "false" end
    if kind == "number" then return number(v) end
    if kind == "string" then return httpResults[v] or quote(v) end
    if kind == "function" then return "function(...) --[[ function body not captured ]] end" .. staticSourceComment(v) end
    if kind == "thread" then return "nil --[[ thread value not captured ]]" end
    return "nil --[[ unsupported value not captured ]]"
end
serialize = function(root)
    if type(root) ~= "table" or proxyInfo[root] then return scalar(root) end
    local ids, nodes = {}, {}
    local function visit(v, depth)
        if type(v) ~= "table" or proxyInfo[v] or ids[v] then return end
        if depth > 15 or #nodes >= 1024 then snapshotLimited = true; return end
        ids[v] = #nodes + 1
        nodes[#nodes + 1] = v
        local n = 0
        for k, x in next, v do
            n += 1
            if n > 150 then break end
            visit(k, depth + 1)
            visit(x, depth + 1)
        end
    end
    visit(root, 0)
    local out = {"(function()", "local __arena_graph = {}"}
    for i = 1, #nodes do out[#out + 1] = "__arena_graph[" .. i .. "] = {}" end
    local function expr(v)
        if ids[v] then return "__arena_graph[" .. ids[v] .. "]" end
        if type(v) == "table" and not proxyInfo[v] then
            return "{ --[[ table depth or graph limit exceeded ]] }"
        end
        return scalar(v)
    end
    for i, node in ipairs(nodes) do
        if getmetatable(node) ~= nil then out[#out + 1] = "--[[ metatable not captured ]]" end
        local n = 0
        for k, v in next, node do
            n += 1
            if n > 150 then snapshotLimited = true; out[#out + 1] = "--[[ table entries truncated ]]"; break end
            out[#out + 1] = "__arena_graph[" .. i .. "][" .. expr(k) .. "] = " .. expr(v)
        end
    end
    out[#out + 1] = "return __arena_graph[1]"
    out[#out + 1] = "end)()"
    return table.concat(out, "\n")
end
local function arguments(...)
    local values = table.pack(...)
    -- If two arguments share tables, snapshot the argument list as a single
    -- graph so that the generated call preserves identity and nil arity.
    local owners, shared, count = {}, false, 0
    local function scan(value, owner, depth)
        if type(value) ~= "table" or proxyInfo[value] then return end
        if owners[value] then
            if owners[value] ~= owner then shared = true end
            return
        end
        if depth > 15 or count >= 1024 then return end
        count += 1; owners[value] = owner
        local n = 0
        for k, v in next, value do
            n += 1
            if n > 150 then break end
            scan(k, owner, depth + 1); scan(v, owner, depth + 1)
        end
    end
    if values.n <= 149 then
        for i = 1, values.n do scan(values[i], i, 0) end
        if shared then return "table.unpack(" .. serialize(values) .. ", 1, " .. values.n .. ")" end
    end
    local out = {}
    for i = 1, values.n do out[i] = serialize(values[i]) end
    return table.concat(out, ", ")
end
local function fresh()
    counter += 1
    return "v" .. counter
end

local b64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
base64Encode = function(data)
    local text = tostring(data)
    local out, index = {}, 1
    while index <= #text do
        local a, b, c = string.byte(text, index, index + 2)
        local packed = a * 65536 + (b or 0) * 256 + (c or 0)
        out[#out + 1] = string.sub(b64Alphabet, math.floor(packed / 262144) % 64 + 1, math.floor(packed / 262144) % 64 + 1)
            .. string.sub(b64Alphabet, math.floor(packed / 4096) % 64 + 1, math.floor(packed / 4096) % 64 + 1)
            .. (b and string.sub(b64Alphabet, math.floor(packed / 64) % 64 + 1, math.floor(packed / 64) % 64 + 1) or "=")
            .. (c and string.sub(b64Alphabet, packed % 64 + 1, packed % 64 + 1) or "=")
        index += 3
    end
    return table.concat(out)
end
base64Decode = function(data)
    local clean = string.gsub(tostring(data), "[^%w%+/=]", "")
    local out = {}
    for block in string.gmatch(clean, "....") do
        local packed = 0
        for position = 1, 4 do
            local char = string.sub(block, position, position)
            local value = 0
            if char ~= "=" then
                local found = string.find(b64Alphabet, char, 1, true)
                if found then value = found - 1 end
            end
            packed = packed * 64 + value
        end
        out[#out + 1] = string.char(math.floor(packed / 65536) % 256)
        if string.sub(block, 3, 3) ~= "=" then out[#out + 1] = string.char(math.floor(packed / 256) % 256) end
        if string.sub(block, 4, 4) ~= "=" then out[#out + 1] = string.char(packed % 256) end
    end
    return table.concat(out)
end
local function access(key)
    if type(key) == "string" and key:match("^[%a_][%w_]*$") and not ({["end"]=true,["if"]=true,["then"]=true,["function"]=true,["local"]=true,["return"]=true,["do"]=true,["for"]=true,["while"]=true,["repeat"]=true,["until"]=true,["else"]=true,["elseif"]=true,["and"]=true,["or"]=true,["not"]=true,["nil"]=true,["false"]=true,["true"]=true,["in"]=true,["break"]=true,["continue"]=true})[key] then
        return "." .. key
    end
    return "[" .. serialize(key) .. "]"
end
local env
local makeProxy, makeVector3, makeInstanceHandle, path2dOperation, cframeInstance, nativeSyncCFrame
local applyRotation, composeRotation, transposeRotation
local game, workspace
-- State for explicitly constructed mock instances only. Generic proxy
-- lookups remain approximate; this is not a complete Roblox data model.
local function canonical(object)
    local info = proxyInfo[object]
    return info and (info.reference or object) or object
end
local function nameOf(object)
    local info = proxyInfo[canonical(object)]
    if not info then return nil end
    if info.present.Name then return info.properties.Name end
    return info.name or info.class
end
local function setParent(object, value)
    object = canonical(object)
    local info = proxyInfo[object]
    local parent = value == nil and nil or canonical(value)
    local parentInfo = parent and proxyInfo[parent]
    if parent ~= nil and (not parentInfo or not parentInfo.class or parentInfo.valueObject) then
        error("Arena Env: mock Parent must be an instance or nil", 3)
    end
    if info.destroyed and parent ~= nil then error("Arena Env: destroyed mock instance cannot be reparented", 3) end
    if parentInfo and parentInfo.destroyed then error("Arena Env: mock parent is destroyed", 3) end
    local ancestor = parent
    local depth = 0
    while ancestor do
        if ancestor == object then error("Arena Env: mock instance parent cycle", 3) end
        depth += 1
        if depth > 1024 then instanceLimited = true; error("Arena Env: mock hierarchy depth limit", 3) end
        local current = proxyInfo[ancestor]
        ancestor = current and current.instanceParent or nil
    end
    if info.instanceParent then
        local old = proxyInfo[info.instanceParent]
        if old then
            for i, child in ipairs(old.instanceChildren) do
                if child == object then table.remove(old.instanceChildren, i); break end
            end
        end
    end
    info.instanceParent = parent
    info.properties.Parent, info.present.Parent = parent, true
    if parentInfo then
        parentInfo.treeTracked = true
        table.insert(parentInfo.instanceChildren, object)
    end
end
local function descendants(object)
    local result, queue, nextIndex = {}, {}, 1
    local parentInfo = proxyInfo[canonical(object)]
    if not parentInfo then return result end
    for _, child in ipairs(parentInfo.instanceChildren) do queue[#queue + 1] = child end
    while nextIndex <= #queue do
        local child = queue[nextIndex]
        nextIndex += 1
        result[#result + 1] = child
        local childInfo = proxyInfo[child]
        if childInfo then
            for _, nested in ipairs(childInfo.instanceChildren) do queue[#queue + 1] = nested end
        end
    end
    return result
end
local function findChild(object, predicate, recursive)
    local info = proxyInfo[canonical(object)]
    local list = recursive and descendants(object) or info.instanceChildren
    for _, child in ipairs(list) do if predicate(proxyInfo[child], child) then return child end end
    return nil
end
local instanceMethods = {GetChildren=true, GetDescendants=true, FindFirstChild=true,
    FindFirstChildOfClass=true, FindFirstChildWhichIsA=true, WaitForChild=true,
    IsA=true, IsDescendantOf=true, GetAttribute=true, SetAttribute=true,
    GetAttributes=true, Destroy=true}
local classParents = {
    Instance = {}, Folder = {Instance=true}, Model = {PVInstance=true, Instance=true},
    Vector3Curve = {Instance=true}, EulerRotationCurve = {Instance=true}, FloatCurve = {Instance=true},
    Part = {BasePart=true, PVInstance=true, Instance=true},
    MeshPart = {BasePart=true, PVInstance=true, Instance=true},
    Frame = {GuiObject=true, GuiBase2d=true, GuiBase=true, Instance=true},
    TextLabel = {GuiObject=true, GuiBase2d=true, GuiBase=true, Instance=true},
    TextButton = {GuiButton=true, GuiObject=true, GuiBase2d=true, GuiBase=true, Instance=true},
    ScreenGui = {LayerCollector=true, GuiBase2d=true, GuiBase=true, Instance=true},
}
local function mockIsA(info, wanted)
    if type(wanted) ~= "string" then error("Arena Env: class name must be a string", 3) end
    if wanted == info.class or wanted == "Instance" then return true end
    local parents = classParents[info.class]
    if not parents then error("Arena Env: unsupported simulated class hierarchy", 3) end
    return parents[wanted] == true
end
-- Member lookups on a simulated instance follow three rules instead of always
-- auto-creating a child: (1) no Roblox member name starts with an underscore, so
-- underscored probes fail as they would in a real client; (2) a name modelled
-- for one class family (BasePart, Humanoid, Player) is an error on other
-- classes; (3) everything else stays permissive because this mock does not model
-- the whole API -- unknown names are simulated values, never real members.
-- Simulated services are always permissive: their API surface is not listed here.
local strictMembers = __arena_strict_members ~= false
local function badlyShapedName(key)
    return type(key) == "string" and (string.sub(key, 1, 1) == "_" or string.find(key, "__", 1, true) ~= nil)
end
local simulatedMembers = {}
for name in string.gmatch([[
Name ClassName Parent Children Archivable Attributes Destroy Clone ClearAllChildren FindFirstChild
FindFirstChildOfClass FindFirstChildWhichIsA FindFirstAncestor FindFirstAncestorOfClass
FindFirstAncestorWhichIsA FindLastChild FindLastChildOfClass GetChildren GetDescendants GetAttribute
GetAttributes SetAttribute GetPropertyChangedSignal GetDescendants IsA IsDescendantOf IsAncestorOf
Remove WaitForChild Changed AncestryChanged ChildAdded ChildRemoved DescendantAdded DescendantRemoving
AttributeChanged Destroying GetDebugId GetFullName GetPivot GetBoundingBox QueryDescendants
Position CFrame Size Orientation Rotation LookVector RightVector UpVector Velocity AssemblyLinearVelocity
AssemblyAngularVelocity RotVelocity AssemblyMass AssemblyRootPart AssemblyCenterOfMass Massless Anchored
CanCollide CanTouch CanQuery CanCollideWith Locked Transparency Reflectance CastShadow Material
Color BrickColor TopSurface BottomSurface FrontSurface BackSurface LeftSurface RightSurface Shape
CollisionGroup CustomPhysicalProperties Density Friction Elasticity FrictionWeight ElasticityWeight
Health MaxHealth WalkSpeed JumpPower JumpHeight HipHeight HumanoidRootPart Head
Torso UpperTorso LowerTorso LeftArm RightArm MoveDirection MoveTo Jump Sit LoadAnimation Animator
TakeDamage Died StateChanged Running Jumping Swimming Climbing Dead HealthChanged
DisplayName UserId AccountAge MembershipType Character CharacterAdded CharacterRemoving PlayerGui
PlayerScripts Backpack Leaderstats Team Camera CameraMinZoomDistance CameraMaxZoomDistance
LocalPlayer UserInputService Chat CanSendGameInvite CustomFields
GetService FindService GetPlayers GetNetworkPing GetLogHistory IsLoaded Loaded PlaceId GameId CreatorId
CreatorType JobId Workspace Players CoreGui CorePackages RobloxReplicatedStorage BindToClose
HttpGet HttpGetAsync HttpPostAsync IsLoaded IsStudio GetJobsInfo GetPlaySessionId SetPlaceId
Text PlaceholderText TextScaled TextWrapped TextSize TextColor3 TextStrokeColor3 TextStrokeTransparency
Font RichText TextXAlignment TextYAlignment TextBounds BackgroundColor3 BackgroundTransparency
BorderColor3 BorderSizePixel BorderMode AutomaticSize Visible ZIndex LayoutOrder Image ImageColor3
ImageTransparency ScaleType SliceCenter SliceScale TileSize ImageRectOffset ImageRectSize
AbsolutePosition AbsoluteSize AbsoluteRotation SelectionImageObject ClipsDescendants Active Modal
Interactable Draggable Style AnchorPoint Position UDim2 AspectRatio AspectType
Value NumberValue StringValue BoolValue ObjectValue IntValue Color3Value
PivotOffset PrimaryPart GetPivot SetPivot WorldPivot WorldPosition Invalidate
Play Pause Stop AdjustSpeed TimePosition TimeLength Looped Volume PlaybackSpeed Playing IsPlaying
PlaybackLoudness SoundId SoundGroup RollOffMode RollOffMinDistance RollOffMaxDistance
TweenSize TweenPosition TweenSizeAndPosition Tween Create Completed PlaybackState
Brightness Ambient OutdoorAmbient FogColor FogStart FogEnd GlobalShadows ClockTime
Gravity StreamingEnabled DistributedGameTime FilteringEnabled EnvironmentDiffuseScale
FieldOfView ViewportSize CurrentCamera CameraType CameraSubject ViewSizeX ViewSizeY
RunService RenderStepped Heartbeat Stepped BindToRenderStep IsStudio IsClient IsServer
PlayerAdded PlayerRemoving CharacterAdded CharacterRemoving Touched TouchEnded
InputBegan InputEnded InputChanged Joined Left Disconnected MessageReceived
MouseButton1Click MouseButton1Down MouseButton1Up Activated Changed ChildAdded ChildRemoved
DescendantAdded DescendantRemoving AncestryChanged AttributeChanged Destroying Died Running
StateChanged HealthChanged DisplayOrder IgnoreGuiInset ResetOnSpawn Enabled Adornee
OnClientEvent OnServerEvent FireServer FireAllClients FireClient InvokeServer InvokeClient
OnClientInvoke OnServerInvoke BindToClose PromptGamePassPurchase PromptPurchase
Chatted PlayerConnecting PlayerDisconnecting PlayerChatted GetPropertyChangedSignal
GetMouse GetNetworkPing GetRankInGroup GetRoleInGroup IsInGroup IsFriendsWith GetFriendsAsync
GetPlayerByUserId GetPlayerFromCharacter GetJoinData GetJoinDataAsync LoadCharacter UnloadCharacter
Kick SetAttribute GetAttribute GetAttributes RemoveDefaultLoadingScreen SetCore SetCoreGuiEnabled
GetCoreGuiEnabled GetGuiInset CaptureFocus ReleaseFocus IsFocused PlaceVersion PlaceId UniverseId
GameId CreatorId CreatorType JobId MaxPlayers RespawnTime DistributedGameTime Gravity HttpEnabled
FilteringEnabled StreamingEnabled ClusterPacket SizeHeight MapName IsLoaded Loaded
TweenService TweenInfo RunService HttpService Players ReplicatedStorage ServerStorage
ServerScriptService StarterGui StarterPack StarterPlayer SoundService Lighting Workspace
CoreGui TextChatService VirtualUser VirtualInputManager UserInputService MarketPlaceService
DataStoreService TeleportService BadgeService GroupService LocalizationService
GetService FindService Services GetServiceAsync
DataStore GetDataStore GetOrderedDataStore GetAsync SetAsync UpdateAsync RemoveAsync
IncrementAsync GetSortedAsync OnUpdate GetRequestBudgetForRequestType
Teleport TeleportAsync TeleportPartyAsync TeleportToPlaceInstance
PromptProductPurchase PromptGamePassPurchase PromptPurchaseFinished
UserInputType KeyCode MouseButton InputState InputObject UserInputState GamepadEnabled
TouchEnabled KeyboardEnabled MouseEnabled AccelerometerEnabled GyroscopeEnabled
MouseIconEnabled MouseDeltaSensitivity ModalEnabled
MouseBehavior MouseIcon GetMouseDelta GetMouseLocation GetFocusedTextBox
BindToRenderStep UnbindFromRenderStep RenderStepped PreRender PreSimulation PostSimulation
IsClient IsServer IsStudio IsRunning ClientAnimatorThrottling
SetCoreGuiEnabled GetCoreGuiEnabled SetCore ResetOnSpawn GetEnabled
RotationType StartCorner FillDirection Padding GridLayout CellPadding CellSize FitWithinBounds
HorizontalAlignment VerticalAlignment UiPadding UiCorner UIGradient UIScale
ItemBorderSize TextXAlignment TextYAlignment TextFits LineHeight WordWrap
GetTextSize GetPropertyChangedSignal IsFocused IsPressed
Ambient OutdoorAmbient GlobalShadows ShadowSoftness FogColor FogStart FogEnd Brightness
EnvironmentDiffuseScale EnvironmentSpecularScale ExposureCompensation ColorShift_Top
ClockTime TimeOfDay GeographicLatitude SunPositionName
ResumeAsync PauseAsync RemoveTag AddTag GetTagged GetTags HasTag
PlaySound PauseSound DestroySound
ClearAllChildren Clone ClearAllChildren FindFirstChild
PromptGamePassPurchaseFinished PromptProductPurchaseFinished PromptSubscriptionPurchase
Subscribe GetSubscriptionStatus
GetPlayerFromCharacter GetPlayerByUserId GetPlayers GetDescendants
IgnoreGuiInset FocusLost Focused InputBegan InputChanged
GetFocusedTextBox GetConnectedGamepads GetSupportedGamepadKeyCodes
IsTenFootInterface IsGamepadButtonDown GetImageForKeyCode
GetViewSize GetMouseLocation
FuzzyFind GetGuiObjectAtPosition GetGuiObjectsAtPosition
SetTitleMessage HttpGet HttpGetAsync HttpPostAsync
URL Encode Body Compression
BindToClose IsLoaded
IsValid Message Deliver
Disconnect Connected Once ConnectParallel Connect
WaitForChild FindFirstChildOfClass FindFirstChildWhichIsA FindFirstAncestorOfClass
IsDescendantOf IsAncestorOf GetFullName GetDebugId Clone Destroy
Wait Resume Status Close Yield Running
]], "%S+") do simulatedMembers[name] = true end
for name in next, instanceMethods do simulatedMembers[name] = true end
local classWithMembers = {
    Instance=true, DataModel=true, Workspace=true, BasePart=true, Part=true, MeshPart=true,
    Model=true, Folder=true, PVInstance=true, Players=true, Player=true, LocalScript=true,
    Script=true, ModuleScript=true, ScreenGui=true, Frame=true, TextLabel=true, TextButton=true,
    GuiObject=true, GuiBase2d=true, GuiBase=true, LayerCollector=true, Humanoid=true, ServerScriptService=true,
}
local apiClassNames = "Accessory,AccessoryDescription,AccountService,Accoutrement,AchievementService,ActivityHistoryEventService,Actor,AdGui,AdPlacement,AdPortal,AdService,AdvancedDragger,AirController,AlignOrientation,AlignPosition,AnalyticsService,AngularVelocity,AnimatedImage,AnimatedImageService,AnimatedImageTrack,Animation,AnimationClip,AnimationClipProvider,AnimationConstraint,AnimationController,AnimationFromVideoCreatorService,AnimationFromVideoCreatorStudioService,AnimationGraphDefinition,AnimationImportData,AnimationNode,AnimationNodeDefinition,AnimationRigData,AnimationStreamTrack,AnimationTrack,AnimationValueNodeDefinition,AnimationValueOutputDefinition,Animator,Annotation,AnnotationsService,AppAgeSignalsService,AppLifecycleObserverService,AppRatingPromptService,AppStorageService,AppUpdateService,ArcHandles,AssetCounterService,AssetDeliveryProxy,AssetImportService,AssetImportSession,AssetManagerService,AssetPatchSettings,AssetQualityService,AssetService,AssetSoundEffect,Atmosphere,AtmosphereSensor,Attachment,AudioAnalyzer,AudioChannelMixer,AudioChannelSplitter,AudioChorus,AudioCompressor,AudioDeviceInput,AudioDeviceOutput,AudioDistortion,AudioEcho,AudioEmitter,AudioEqualizer,AudioFader,AudioFilter,AudioFlanger,AudioFocusService,AudioGate,AudioLimiter,AudioListener,AudioPages,AudioPitchShifter,AudioPlayer,AudioRecorder,AudioReverb,AudioSearchParams,AudioSpeechToText,AudioTextToSpeech,AudioTremolo,AudioWindSynthesizer,AuroraScriptObject,AvatarAbilityRules,AvatarAccessoryRules,AvatarAnimationRules,AvatarBodyRules,AvatarChatService,AvatarClothingRules,AvatarCollisionRules,AvatarCreationService,AvatarEditorService,AvatarImportService,AvatarRules,AvatarSettings,BackendReplicatedStorage,BackendServerScriptService,BackendServerStorage,Backpack,BackpackItem,BadgeService,BallSocketConstraint,BanHistoryPages,BaseCoreGuiConfiguration,BaseImportData,BasePart,BasePlayerGui,BaseRemoteEvent,BaseScript,BaseWrap,Beam,BevelMesh,BillboardGui,BinaryStringValue,BindableEvent,BindableFunction,BlockMesh,BloomEffect,BlurEffect,BodyAngularVelocity,BodyColors,BodyForce,BodyGyro,BodyMover,BodyPartDescription,BodyPosition,BodyThrust,BodyVelocity,Bone,BoolValue,BoxHandleAdornment,BranchService,Breakpoint,BrickColorValue,BrowserService,BubbleChatConfiguration,BubbleChatMessageProperties,BugReporterService,BulkImportService,BuoyancySensor,CFrameValue,CSGDictionaryService,CacheableContentProvider,CallingService,CalloutService,Camera,CanvasGroup,Capture,CaptureService,CapturesPages,CapturesViewConfiguration,CatalogPages,ChangeHistoryService,ChangeHistoryStreamingService,ChannelSelectorSoundEffect,ChannelTabsConfiguration,CharacterAppearance,CharacterMesh,Chat,ChatInputBarConfiguration,ChatWindowConfiguration,ChatWindowMessageProperties,ChorusSoundEffect,ClickDetector,ClientReplicator,ClientStorageService,ClimbController,Clothing,CloudCRUDService,CloudExecutionService,CloudLocalizationTable,Clouds,ClusterPacketCache,Collaborator,CollaboratorsService,CollectionService,Color3Value,ColorCorrectionEffect,ColorGradingEffect,CommerceService,CompositeValueCurve,CompressorSoundEffect,ConeHandleAdornment,ConfigService,ConfigSnapshot,Configuration,ConfigureServerService,ConnectivityService,Constraint,ContentProvider,ContextActionService,ControlState,Controller,ControllerBase,ControllerManager,ControllerPartSensor,ControllerSensor,ControllerService,CookiesService,CoreGui,CoreGuiConfiguration,CorePackages,CoreScript,CoreScriptDebuggingManagerHelper,CoreScriptSyncService,CornerWedgePart,CreationDBService,CreatorStoreService,CrossDMScriptChangeListener,CurveAnimation,CustomEvent,CustomEventReceiver,CustomLog,CustomSoundEffect,CylinderHandleAdornment,CylinderMesh,CylindricalConstraint,DataModel,DataModelDiff,DataModelMesh,DataModelSession,DataStore,DataStoreGetOptions,DataStoreIncrementOptions,DataStoreInfo,DataStoreKey,DataStoreKeyInfo,DataStoreKeyPages,DataStoreListingPages,DataStoreObjectVersionInfo,DataStoreOptions,DataStorePages,DataStoreService,DataStoreSetOptions,DataStoreVersionPages,Debris,DebugSettings,DebuggablePluginWatcher,DebuggerBreakpoint,DebuggerConnection,DebuggerConnectionManager,DebuggerLuaResponse,DebuggerManager,DebuggerUIService,DebuggerVariable,DebuggerWatch,Decal,DeferredAssetManagerService,DepthOfFieldEffect,DesignFoundationsService,DeviceDisplayService,DeviceIdService,Dialog,DialogChoice,DigitsRigDescription,DisplayWakeLock,DistortionSoundEffect,DockWidgetPluginGui,DoubleConstrainedValue,DraftsService,DragDetector,Dragger,DraggerService,DynamicRotate,EchoSoundEffect,EditableImage,EditableMesh,EditableService,EditorSourceService,EncodingService,EqualizerSoundEffect,EulerRotationCurve,EventIngestService,ExampleV2Service,ExecutedRemoteCommand,ExperienceAuthService,ExperienceInviteOptions,ExperienceNotificationService,ExperienceService,ExperienceStateCaptureService,ExperienceStateRecordingService,ExplorerFilter,ExplorerFilterAutocompleter,ExplorerServiceVisibilityService,Explosion,ExternalIdentityService,FaceAnimatorService,FaceControls,FaceInstance,FacialAgeEstimationService,FacialAnimationRecordingService,FacialAnimationStreamingServiceStats,FacialAnimationStreamingServiceV2,FacialAnimationStreamingSubsessionStats,FacsImportData,Feature,FeatureRestrictionManager,File,FileManagerService,FileMesh,FileSyncReplicationService,Fire,Flag,FlagStand,FlagStandService,FlangeSoundEffect,FloatCurve,FloorWire,FluidForceSensor,FlyweightService,Folder,ForceField,FormFactorPart,Frame,FriendPages,FriendService,FriendsCallingInstance,FriendsCallingParticipant,FunctionalTest,GamePassService,GameSettings,GamepadService,GeneratedFolder,GenerationService,GenericChallengeService,GenericSettings,Geometry,GeometryService,GetTextBoundsParams,GlobalDataStore,GlobalSettings,Glue,GongService,GroundController,GroupImportData,GroupService,GuiBase,GuiBase2d,GuiBase3d,GuiButton,GuiLabel,GuiMain,GuiObject,GuiService,GuidRegistryService,HSRDataContentProvider,HandleAdornment,Handles,HandlesBase,HapticEffect,HapticService,HarmonyService,Hat,HeapProfilerService,HeatmapQueryService,HeatmapService,HeightmapImporterService,HiddenSurfaceRemovalAsset,Highlight,HingeConstraint,Hint,Hole,Hopper,HopperBin,HttpRbxApiService,HttpRequest,HttpService,Humanoid,HumanoidController,HumanoidDescription,HumanoidRigDescription,IKControl,ILegacyStudioBridge,IXPService,ImageButton,ImageHandleAdornment,ImageLabel,ImageScreenCaptureService,ImportSession,IncrementalPatchBuilder,InputAction,InputActionLabel,InputBinding,InputContext,InputObject,InsertService,Instance,InstanceAdornment,InstanceExtensionsService,InstanceFileSyncService,IntConstrainedValue,IntValue,IntentService,InternalMessagingService,InternalMessagingServiceVerifier,IntersectOperation,InventoryPages,JointImportData,JointInstance,JointsService,KeyboardService,Keyframe,KeyframeMarker,KeyframeSequence,KeyframeSequenceProvider,LanguageService,LayerCollector,LegacyStudioBridge,Light,Lighting,LineForce,LineHandleAdornment,LinearVelocity,LinkingService,LiveScriptingService,LiveSyncService,LocalDebuggerConnection,LocalScript,LocalStorageService,LocalizationService,LocalizationTable,LodDataEntity,LodDataService,LogReporterService,LogService,Logger,LoginService,LuaSettings,LuaSourceContainer,LuaWebService,LuauExpression,LuauExpressionService,LuauScriptAnalyzerService,MLModelDeliveryService,MLService,MLSession,MakeupDescription,ManualGlue,ManualSurfaceJointInstance,ManualWeld,MarkerCurve,MarketplaceService,MatchmakingService,MaterialGenerationService,MaterialImportData,MaterialService,MaterialVariant,MemStorageConnection,MemStorageService,MemoryStoreDistributedCounter,MemoryStoreHashMap,MemoryStoreHashMapPages,MemoryStoreQueue,MemoryStoreService,MemoryStoreSortedMap,MeshContentProvider,MeshImportData,MeshPart,Message,MessageBusConnection,MessageBusService,MessagingService,MetaBreakpoint,MetaBreakpointContext,MetaBreakpointManager,MicroProfilerService,Model,ModerationService,ModuleScript,MomentsService,Motor,Motor6D,MotorFeature,Mouse,MouseService,MultipleDocumentInterfaceInstance,NegateOperation,NetworkClient,NetworkMarker,NetworkPeer,NetworkReplicator,NetworkServer,NetworkSettings,NoCollisionConstraint,Noise,NonReplicatedCSGDictionaryService,NotificationService,NumberPose,NumberValue,ObjectValue,OmniRecommendationsService,OpenCloudApiV1,OpenCloudService,OperationGraph,OrderedDataStore,OutfitPages,OutputLink,PVAdornment,PVInstance,PackageLink,PackageService,PackageUIService,Packages,Pages,Pants,ParabolaAdornment,Part,PartAdornment,PartOperation,PartOperationAsset,ParticleEmitter,PartyEmulatorService,PatchBundlerFileWatch,PatchMapping,Path,Path2D,Path3D,PathfindingLink,PathfindingModifier,PathfindingService,PausedState,PausedStateBreakpoint,PausedStateException,PerformanceControlService,PermissionsService,PhysicsService,PhysicsSettings,PinShortcutService,PitchShiftSoundEffect,PlaceAssetIdsService,PlaceStatsService,PlacesService,Plane,PlaneConstraint,Platform,PlatformCloudStorageService,PlatformFriendsService,PlatformLibraries,Player,PlayerData,PlayerDataRecord,PlayerDataRecordConfig,PlayerDataService,PlayerEmulatorService,PlayerGui,PlayerHydrationService,PlayerListConfiguration,PlayerMouse,PlayerScripts,PlayerViewService,Players,Plugin,PluginAction,PluginCapabilities,PluginConnection,PluginConnectionService,PluginDebugService,PluginDragEvent,PluginGui,PluginGuiService,PluginManagementService,PluginManager,PluginManagerInterface,PluginMenu,PluginMouse,PluginPolicyService,PluginToolbar,PluginToolbarButton,PointLight,PointsService,PolicyService,PopLatencyService,Pose,PoseBase,PostEffect,Preloaded,PrismaticConstraint,ProceduralBehaviorSchedulerService,ProceduralModel,ProcessInstancePhysicsService,ProjectService,ProximityPrompt,ProximityPromptService,PublishService,PyramidHandleAdornment,QWidgetPluginGui,QueueService,RTAnimationTracker,RayValue,RbxAnalyticsService,RealtimeMedia,RecommendationPages,RecommendationService,ReflectionMetadata,ReflectionMetadataCallbacks,ReflectionMetadataClass,ReflectionMetadataClasses,ReflectionMetadataEnum,ReflectionMetadataEnumItem,ReflectionMetadataEnums,ReflectionMetadataEvents,ReflectionMetadataFunctions,ReflectionMetadataItem,ReflectionMetadataMember,ReflectionMetadataProperties,ReflectionMetadataYieldFunctions,ReflectionService,RelativeGui,RemoteCommandService,RemoteCursorService,RemoteDebuggerServer,RemoteEvent,RemoteFunction,RenderSettings,RenderingTest,ReplicatedFirst,ReplicatedStorage,RequestOrchestratorService,ReverbSoundEffect,RibbonNotificationService,RigidConstraint,RobloxPluginGuiService,RobloxReplicatedStorage,RobloxSerializableInstance,RobloxServerStorage,RocketPropulsion,RodConstraint,RolloutValidation,RolloutValidationService,RomarkRbxAnalyticsService,RomarkService,RootImportData,RopeConstraint,Rotate,RotateP,RotateV,RotationCurve,RtMessagingService,RunService,RunningAverageItemDouble,RunningAverageItemInt,RunningAverageTimeIntervalItem,RuntimeContentService,RuntimeScriptService,SafetyService,SceneAnalysisService,ScreenGui,ScreenshotCapture,ScreenshotHud,Script,ScriptBuilder,ScriptChangeService,ScriptCloneWatcher,ScriptCloneWatcherHelper,ScriptCommitService,ScriptContext,ScriptDebugger,ScriptDebuggerService,ScriptDocument,ScriptEditorService,ScriptProfilerService,ScriptRegistrationService,ScriptRuntime,ScriptScannerService,ScriptService,ScrollingFrame,Seat,Selection,SelectionBox,SelectionHighlightManager,SelectionLasso,SelectionPartLasso,SelectionPointLasso,SelectionSphere,SelfViewConfiguration,SensorBase,SerializationService,ServerReplicator,ServerScriptService,ServerStorage,ServiceProvider,ServiceVisibilityService,SessionCheckService,SessionService,SharedTableRegistry,Shirt,ShirtGraphic,SkateboardController,SkateboardPlatform,Skin,Sky,SlidingBallConstraint,SlimAnimationDataEntity,SlimAnimationReplicationService,SlimContentProvider,SlimDebugSettings,SlimReplicationService,SlimService,Smoke,SmoothVoxelsUpgraderService,Snap,SocialService,SolidModelContentProvider,Sound,SoundEffect,SoundGroup,SoundService,SoundShimService,Sparkles,SpawnLocation,SpawnerService,SpecialMesh,SphereHandleAdornment,SpotLight,SpringConstraint,StackFrame,StandalonePluginScripts,StandardPages,StandardQueue,StartPageService,StarterCharacterScripts,StarterGear,StarterGui,StarterPack,StarterPlayer,StarterPlayerScripts,StartupMessageService,StateMachineDefinition,StateMachineTransitionDefinition,Stats,StatsItem,Status,StopWatchReporter,StringValue,Studio,StudioActionOverride,StudioAssetService,StudioAttachment,StudioCallout,StudioCameraService,StudioCaptureService,StudioData,StudioDeviceEmulatorService,StudioDeviceSimulatorService,StudioObjectBase,StudioPublishService,StudioScreenshotCapture,StudioScriptDebugEventListener,StudioSdkService,StudioService,StudioTestService,StudioTheme,StudioUserService,StudioWidget,StudioWidgetsService,StyleBase,StyleDerive,StyleLink,StyleQuery,StyleRule,StyleSheet,StylingService,SunRaysEffect,SurfaceAppearance,SurfaceGui,SurfaceGuiBase,SurfaceLight,SurfaceSelection,SwimController,SyncScriptBuilder,SystemThemeService,TaskScheduler,Team,TeamCreateData,TeamCreatePublishService,TeamCreateService,Teams,TelemetryService,TeleportAsyncResult,TeleportOptions,TeleportService,TemporaryCageMeshProvider,TemporaryScriptService,Terrain,TerrainDetail,TerrainIterateOperation,TerrainModifyOperation,TerrainReadOperation,TerrainRegion,TerrainWriteOperation,TestCase,TestService,TextBox,TextBoxService,TextButton,TextChannel,TextChannelWindow,TextChatCommand,TextChatConfigurations,TextChatMessage,TextChatMessageProperties,TextChatService,TextDocument,TextFilterResult,TextFilterTranslatedResult,TextGenerator,TextLabel,TextService,TextSource,Texture,TextureGenerationPartGroup,TextureGenerationService,TextureGenerationUnwrappingRequest,ThirdPartyUserService,ThreadState,TimerService,ToastNotificationService,Tool,Torque,TorsionSpringConstraint,TotalCountTimeIntervalItem,TouchInputService,TouchTransmitter,TraceRouteService,TracerService,TrackerLodController,TrackerStreamAnimation,Trail,Translator,TremoloSoundEffect,TriangleMeshPart,TrussPart,TutorialService,Tween,TweenBase,TweenService,UGCAvatarService,UGCValidationService,UIAspectRatioConstraint,UIBase,UIComponent,UIConstraint,UICorner,UIDragDetector,UIDragDetectorService,UIFlexItem,UIGradient,UIGridLayout,UIGridStyleLayout,UILayout,UIListLayout,UIPadding,UIPageLayout,UIScale,UIShadow,UISizeConstraint,UIStroke,UITableLayout,UITextSizeConstraint,UnionOperation,UniqueIdLookupService,UniversalConstraint,UnreliableRemoteEvent,UnvalidatedAssetService,UserGameSettings,UserInputService,UserService,UserSettings,UserStorageService,VRService,VRStatusService,ValueBase,ValueCurve,Vector3Curve,Vector3Value,VectorForce,VehicleController,VehicleSeat,VelocityMotor,VersionControlService,VideoCapture,VideoCaptureService,VideoDeviceInput,VideoDisplay,VideoFrame,VideoPlayer,VideoSampler,VideoScreenCaptureService,VideoService,ViewportCamera,ViewportFrame,VirtualInput,VirtualInputManager,VirtualUser,VisibilityCheckDispatcher,Visit,VisualizationMode,VisualizationModeCategory,VisualizationModeService,VoiceChatInternal,VoiceChatService,VoxelBuffer,WebSocketClient,WebSocketService,WebStreamClient,WebViewService,WedgePart,Weld,WeldConstraint,WindowProtocolService,Wire,WireframeHandleAdornment,Workspace,WorkspaceAnnotation,WorldModel,WorldRoot,WrapContentProvider,WrapDeformMeshProvider,WrapDeformer,WrapLayer,WrapTarget,WrapTextureTransfer"
local apiClasses = {}
for name in string.gmatch(apiClassNames, "[^,]+") do apiClasses[name] = true end
local modelledServices = {}
for name in string.gmatch([[Workspace Players RunService ReplicatedStorage ServerStorage ServerScriptService
StarterGui StarterPack StarterPlayer Lighting SoundService TweenService HttpService UserInputService
MarketplaceService DataStoreService TeleportService BadgeService GroupService LocalizationService
TextChatService VirtualUser CoreGui EncodingService ContentProvider CollectionService PathfindingService
ProximityPromptService GuiService ContextActionService HapticService VRService AnalyticsService
PolicyService SocialService TeamService TestService InsertService]], "%S+") do
    modelledServices[name] = true
end

-- Common BasePart defaults, reported only until the target writes its own
-- value. They are a fixed snapshot, not engine state: no physics runs here.
local partClasses = {Part=true, MeshPart=true, WedgePart=true, TrussPart=true, BasePart=true, CornerWedgePart=true}
-- Values that need makeVector3/Enum are built on first use, after those exist.
local partDefaults = {Anchored=false, CanCollide=true, CanTouch=true, CanQuery=true,
    Transparency=0, Reflectance=0, CastShadow=true, Massless=false, Locked=false,
    CollisionGroup="Default"}
local function partDefault(key)
    if key == "Size" then return makeVector3(4, 1, 2) end
    return partDefaults[key]
end
-- A few member names are only valid on one class family here. Read one on the
-- wrong class is an error instead of a fabricated child.
local memberClass = {}
for _, name in ipairs({"Health","MaxHealth","WalkSpeed","JumpPower","JumpHeight","HipHeight",
    "MoveDirection","HumanoidRootPart","Animator","Head","Torso","UpperTorso","LowerTorso",
    "LeftArm","RightArm","TakeDamage","LoadAnimation","StateChanged","Jumping","Swimming",
    "Climbing","Running","Dead","HealthChanged","MoveTo","Sit","LoadAnimation"}) do
    memberClass[name] = "Humanoid"
end
for _, name in ipairs({"Position","CFrame","Orientation","Rotation","LookVector","RightVector",
    "UpVector","Velocity","AssemblyLinearVelocity","AssemblyAngularVelocity","RotVelocity",
    "AssemblyMass","AssemblyRootPart","AssemblyCenterOfMass","Massless","Anchored","CanCollide",
    "CanTouch","CanQuery","Locked","Transparency","Reflectance","CastShadow","Material","Color",
    "BrickColor","TopSurface","BottomSurface","FrontSurface","BackSurface","LeftSurface",
    "RightSurface","Shape","CollisionGroup","CustomPhysicalProperties","Density","Friction",
    "Elasticity","Mass","MeshId","TextureID"}) do
    memberClass[name] = "BasePart"
end
for _, name in ipairs({"DisplayName","UserId","AccountAge","MembershipType","Character",
    "CharacterAdded","CharacterRemoving","PlayerGui","PlayerScripts","Backpack","Leaderstats",
    "Team","CanSendGameInvite","CustomFields"}) do
    memberClass[name] = "Player"
end
local guiClasses = {Frame=true, TextLabel=true, TextButton=true, TextBox=true, ImageLabel=true,
    ImageButton=true, ScrollingFrame=true, ScreenGui=true, GuiButton=true, GuiObject=true,
    GuiBase2d=true, GuiBase=true, LayerCollector=true, BillboardGui=true, SurfaceGui=true,
    ViewportFrame=true, UIGridLayout=true, UIListLayout=true, UIPadding=true, UICorner=true}
local guiMembers = {Position=true, Size=true, AnchorPoint=true, BackgroundColor3=true,
    BackgroundTransparency=true, BorderColor3=true, BorderSizePixel=true, BorderMode=true,
    AutomaticSize=true, Visible=true, ZIndex=true, LayoutOrder=true, ClipsDescendants=true,
    Active=true, Modal=true, Interactable=true, Draggable=true, Style=true, SelectionImageObject=true,
    AbsolutePosition=true, AbsoluteSize=true, AbsoluteRotation=true, IgnoreGuiInset=true,
    DisplayOrder=true, ResetOnSpawn=true, Enabled=true, Adornee=true, TextXAlignment=true,
    TextYAlignment=true, TextFits=true, LineHeight=true, WordWrap=true}
local function memberAllowed(info, key)
    if guiClasses[info.class] and guiMembers[key] then return true end
    local required = memberClass[key]
    if not required then return true end
    if required == "BasePart" then return partClasses[info.class] == true end
    if required == "Humanoid" then return info.class == "Humanoid" or info.isCharacter == true end
    if required == "Player" then return info.class == "Player" end
    return false
end
-- Only these names may be created implicitly, and only on the class noted here.
local inferableParents = {LocalPlayer="Players", Character="Player", PlayerGui="Player", Humanoid="Model"}
local inferableChildClass = {LocalPlayer="Player", Character="Model", PlayerGui="PlayerGui", Humanoid="Humanoid"}

local typedProperties = {
    DataModel = {PlaceId = __arena_place_id or 1682398744, GameId = 4782903151, JobId = __arena_job_id or "5b0f3c62-8b1a-4c47-9b8f-1a2d3e4f5a6b",
        PrivateServerId = "", PlaceVersion = 1, CreatorId = 1},
    Workspace = {Gravity = 196.2, FilteringEnabled = true, StreamingEnabled = false, DistributedGameTime = 0},
    Players = {MaxPlayers = 12, RespawnTime = 5},
}

local enumData = {
    KeyCode = "None=0,Backspace=8,Tab=9,Clear=12,Return=13,Pause=19,Escape=27,Space=32,QuotedDouble=34,Hash=35,Dollar=36,Percent=37,Ampersand=38,Quote=39,LeftParenthesis=40,RightParenthesis=41,Asterisk=42,Plus=43,Comma=44,Minus=45,Period=46,Slash=47,Zero=48,One=49,Two=50,Three=51,Four=52,Five=53,Six=54,Seven=55,Eight=56,Nine=57,Colon=58,Semicolon=59,LessThan=60,Equals=61,GreaterThan=62,Question=63,At=64,LeftBracket=91,BackSlash=92,RightBracket=93,Caret=94,Underscore=95,Backquote=96,A=97,B=98,C=99,D=100,E=101,F=102,G=103,H=104,I=105,J=106,K=107,L=108,M=109,N=110,O=111,P=112,Q=113,R=114,S=115,T=116,U=117,V=118,W=119,X=120,Y=121,Z=122,LeftCurly=123,Pipe=124,RightCurly=125,Tilde=126,Delete=127,World0=160,World1=161,World2=162,World3=163,World4=164,World5=165,World6=166,World7=167,World8=168,World9=169,World10=170,World11=171,World12=172,World13=173,World14=174,World15=175,World16=176,World17=177,World18=178,World19=179,World20=180,World21=181,World22=182,World23=183,World24=184,World25=185,World26=186,World27=187,World28=188,World29=189,World30=190,World31=191,World32=192,World33=193,World34=194,World35=195,World36=196,World37=197,World38=198,World39=199,World40=200,World41=201,World42=202,World43=203,World44=204,World45=205,World46=206,World47=207,World48=208,World49=209,World50=210,World51=211,World52=212,World53=213,World54=214,World55=215,World56=216,World57=217,World58=218,World59=219,World60=220,World61=221,World62=222,World63=223,World64=224,World65=225,World66=226,World67=227,World68=228,World69=229,World70=230,World71=231,World72=232,World73=233,World74=234,World75=235,World76=236,World77=237,World78=238,World79=239,World80=240,World81=241,World82=242,World83=243,World84=244,World85=245,World86=246,World87=247,World88=248,World89=249,World90=250,World91=251,World92=252,World93=253,World94=254,World95=255,KeypadZero=256,KeypadOne=257,KeypadTwo=258,KeypadThree=259,KeypadFour=260,KeypadFive=261,KeypadSix=262,KeypadSeven=263,KeypadEight=264,KeypadNine=265,KeypadPeriod=266,KeypadDivide=267,KeypadMultiply=268,KeypadMinus=269,KeypadPlus=270,KeypadEnter=271,KeypadEquals=272,Up=273,Down=274,Right=275,Left=276,Insert=277,Home=278,End=279,PageUp=280,PageDown=281,F1=282,F2=283,F3=284,F4=285,F5=286,F6=287,F7=288,F8=289,F9=290,F10=291,F11=292,F12=293,F13=294,F14=295,F15=296,NumLock=300,CapsLock=301,ScrollLock=302,RightShift=303,LeftShift=304,RightControl=305,LeftControl=306,RightAlt=307,LeftAlt=308,RightMeta=309,LeftMeta=310,LeftSuper=311,RightSuper=312,Mode=313,Compose=314,Help=315,Print=316,SysReq=317,Break=318,Menu=319,Power=320,Euro=321,Undo=322,ButtonX=1000,ButtonY=1001,ButtonA=1002,ButtonB=1003,ButtonR1=1004,ButtonL1=1005,ButtonR2=1006,ButtonL2=1007,ButtonR3=1008,ButtonL3=1009,ButtonStart=1010,ButtonSelect=1011,DPadLeft=1012,DPadRight=1013,DPadUp=1014,DPadDown=1015,Thumbstick1=1016,Thumbstick2=1017,Thumbstick1Up=1018,Thumbstick1Down=1019,Thumbstick1Left=1020,Thumbstick1Right=1021,Thumbstick2Up=1022,Thumbstick2Down=1023,Thumbstick2Left=1024,Thumbstick2Right=1025,MouseLeftButton=1026,MouseRightButton=1027,MouseMiddleButton=1028,MouseBackButton=1029,MouseNoButton=1030,MouseX=1031,MouseY=1032,MousePosition=1033,TouchPosition=1034,MouseWheel=1035,TrackpadPan=1040,TrackpadPinch=1045,MouseDelta=1048,TouchDelta=1049,TouchPinch=1050,ButtonCenter=1051,ButtonBack=1052,ButtonUp=1053,ButtonDown=1054,ButtonLeft=1055,ButtonRight=1056,Unknown=0",
    Material = "Plastic=256,SmoothPlastic=272,Neon=288,Wood=512,WoodPlanks=528,Marble=784,Basalt=788,Slate=800,CrackedLava=804,Concrete=816,Limestone=820,Granite=832,Pavement=836,Brick=848,Pebble=864,Cobblestone=880,Rock=896,Sandstone=912,CorrodedMetal=1040,DiamondPlate=1056,Foil=1072,Metal=1088,Grass=1280,LeafyGrass=1284,Sand=1296,Fabric=1312,Snow=1328,Mud=1344,Ground=1360,Asphalt=1376,Salt=1392,Ice=1536,Glacier=1552,Glass=1568,ForceField=1584,Air=1792,Water=2048,Cardboard=2304,Carpet=2305,CeramicTiles=2306,ClayRoofTiles=2307,RoofShingles=2308,Leather=2309,Plaster=2310,Rubber=2311",
    SurfaceType = "Smooth=0,Glue=1,Weld=2,Studs=3,Inlet=4,Universal=5,Hinge=6,Motor=7,SteppingMotor=8,SmoothNoOutlines=10",
    EasingStyle = "Linear=0,Sine=1,Back=2,Quad=3,Quart=4,Quint=5,Bounce=6,Elastic=7,Exponential=8,Circular=9,Cubic=10",
    EasingDirection = "In=0,Out=1,InOut=2",
    UserInputType = "MouseButton1=0,MouseButton2=1,MouseButton3=2,MouseWheel=3,MouseMovement=4,Touch=7,Keyboard=8,Focus=9,Accelerometer=10,Gyro=11,Gamepad1=12,Gamepad2=13,Gamepad3=14,Gamepad4=15,Gamepad5=16,Gamepad6=17,Gamepad7=18,Gamepad8=19,TextInput=20,InputMethod=21,None=22",
    RaycastFilterType = "Exclude=0,Include=1",
    CompressionAlgorithm = "Zstd=0",
    CreatorType = "User=0,Group=1",
    Font = "Legacy=0,Arial=1,ArialBold=2,SourceSans=3,SourceSansBold=4,SourceSansLight=5,SourceSansItalic=6,Bodoni=7,Garamond=8,Cartoon=9,Code=10,Highway=11,SciFi=12,Arcade=13,Fantasy=14,Antique=15,SourceSansSemibold=16,Gotham=17,GothamMedium=18,GothamBold=19,GothamBlack=20,AmaticSC=21,Bangers=22,Creepster=23,DenkOne=24,Fondamento=25,FredokaOne=26,GrenzeGotisch=27,IndieFlower=28,JosefinSans=29,Jura=30,Kalam=31,LuckiestGuy=32,Merriweather=33,Michroma=34,Nunito=35,Oswald=36,PatrickHand=37,PermanentMarker=38,Roboto=39,RobotoCondensed=40,RobotoMono=41,Sarpanch=42,SpecialElite=43,TitilliumWeb=44,Ubuntu=45,BuilderSans=46,BuilderSansMedium=47,BuilderSansBold=48,BuilderSansExtraBold=49,Arimo=50,ArimoBold=51,Unknown=100",
    NormalId = "Right=0,Top=1,Back=2,Left=3,Bottom=4,Front=5",
}
local enumValues = {}
local function enumValue(enumType, itemName)
    local values = enumValues[enumType]
    if not values then
        values = {}
        local text = enumData[enumType]
        if text then
            for pair in string.gmatch(text, "[^,]+") do
                local key, value = string.match(pair, "^(.-)=(-?%d+)$")
                if key then values[key] = tonumber(value) end
            end
        end
        enumValues[enumType] = values
    end
    return values[itemName]
end

local function unknownMember(info, key)
    if type(key) ~= "string" or key == "" then
        error("Arena Env: simulated instance member must be a non-empty string", 2)
    end
    local shown = #key > 128 and string.sub(key, 1, 128) .. "..." or key
    error(shown .. " is not a valid member of " .. (info.name or info.class or "Instance"), 2)
end
nativeSyncCFrame = function(object, position, cframe)
    local info = proxyInfo[canonical(object)]
    if not info then return end
    info.properties.Position, info.present.Position = position, true
    info.properties.CFrame, info.present.CFrame = cframe, true
    info.position, info.rotation = nil, nil
    emitSet(info.path .. ".Position", serialize(position), shapeOf(position))
    emitSet(info.path .. ".CFrame", serialize(cframe), shapeOf(cframe))
end
-- Members that are functions on a real client. They are surfaced as closures
-- so `type` and `typeof` answer "function" instead of "table"; the call still
-- goes through the proxy, so tracing is unchanged.
local functionMembers = {}
for _, name in ipairs({"HttpGet", "HttpGetAsync", "HttpPostAsync", "GetService", "FindService",
    "IsLoaded", "IsClient", "IsServer", "IsStudio", "IsRunning", "SmoothDamp", "GetTextSize", "GetJobsInfo", "GetPlaySessionId", "SetPlaceId", "BindToClose", "GetPlayers",
    "GetNetworkPing", "GetLogHistory", "GetChildren", "GetDescendants", "FindFirstChild",
    "FindFirstChildOfClass", "FindFirstChildWhichIsA", "WaitForChild", "IsA", "IsDescendantOf",
    "Destroy", "Clone", "GetAttribute", "SetAttribute", "GetAttributes", "IsPropertyModified", "ResetPropertyToDefault", "InsertKey", "SetKeys", "GetKeys", "GetKeyAtIndex", "GetKeyIndicesAtTime", "RemoveKeyAtIndex", "GetValueAtTime", "GetAnglesAtTime", "GetRotationAtTime", "SetBaseMaterialOverride", "GetBaseMaterialOverride", "Connect", "Once",
    "Disconnect", "ConnectParallel", "Fire", "Invoke", "SendMessage", "GetPropertyChangedSignal"}) do
    functionMembers[name] = true
end
local functionWrappers = setmetatable({}, {__mode = "k"})
local function curveValue(keys, t)
    if #keys == 0 then return nil end
    if t <= keys[1].time then return keys[1].value end
    for i=2,#keys do
        local a,b=keys[i-1],keys[i]
        if t == b.time then return b.value end
        if t < b.time then
            local mode = a.interpolation and proxyInfo[a.interpolation]
            mode = mode and mode.enumItem and mode.enumItem.name
            if mode == "Constant" then return a.value end
            if mode == "Linear" then return a.value+(b.value-a.value)*(t-a.time)/(b.time-a.time) end
            if mode == "Cubic" then
                curveLimited = true
                local dt = b.time-a.time
                local u = (t-a.time)/dt
                local u2,u3=u*u,u*u*u
                emit("-- Arena Env: cubic FloatCurve uses approximate Hermite interpolation")
                return (2*u3-3*u2+1)*a.value + (u3-2*u2+u)*dt*(a.rightTangent or 0)
                    + (-2*u3+3*u2)*b.value + (u3-u2)*dt*(b.leftTangent or 0)
            end
            curveLimited = true
            error("Arena Env: unsupported FloatCurve interpolation", 3)
        end
    end
    return keys[#keys].value
end
-- Curve axes are actual named FloatCurve children. Discover them on each
-- access so renames, reparenting and explicitly created children stay visible.
local function curveAxis(owner, axis)
    return findChild(owner, function(info, child)
        return info.class == "FloatCurve" and not info.destroyed and nameOf(child) == axis
    end, false)
end
local function curveKeyCopy(key)
    local value = env.FloatCurveKey.new(key.time, key.value, key.interpolation)
    local info = proxyInfo[value]
    if key.leftTangent ~= nil then info.properties.LeftTangent, info.present.LeftTangent = key.leftTangent, true end
    if key.rightTangent ~= nil then info.properties.RightTangent, info.present.RightTangent = key.rightTangent, true end
    return value
end
-- Luau requires the same __eq function on both metatables.
local function proxyEquals(left, right)
    local a, b = proxyInfo[left], proxyInfo[right]
    if a and b and a.class == "InstanceHandle" and b.class == "InstanceHandle" and a.valueObject and b.valueObject then
        return a.handleIdentity == b.handleIdentity
    end
    return rawequal(left, right)
end

makeProxy = function(path, class, parent, key)
    local object = {}
    local info = {path=path, class=class, parent=parent, key=key, children={}, properties={}, present={}, instanceChildren={}, attributes={}}
    proxyInfo[object] = info
    setmetatable(object, {
        -- Roblox Instance metatables are locked to ordinary getmetatable.
        -- Root proxies are tables internally, so hide their implementation.
        __metatable = (class == "DataModel" or class == "Workspace") and "The metatable is locked" or nil,
        __index = function(_, k)
            if __arena_psu_trace == true then
                if type(k) == "string" and #k <= 512 and validUtf8(k) then
                    record({kind="property_read", path=path, name=k,
                        note="simulated proxy; may include mock-internal reads",
                        text="-- PSU logger: simulated proxy read " .. path .. "[" .. quote(k) .. "]"})
                else
                    record({kind="note", text="-- PSU logger: non-string, binary or oversized proxy key omitted"})
                end
            end
            if info.class == "FloatCurve" and k == "Length" then return #(info.keys or {}) end
            if info.class == "EulerRotationCurve" and k == "RotationOrder" and not info.present[k] then return env.Enum.RotationOrder.XYZ end
            if info.class == "FloatCurveKey" and info.valueObject and (k == "LeftTangent" or k == "RightTangent") then return info.properties[k] end
            if info.present[k] then return info.properties[k] end
            if info.class == "InstanceHandle" and info.valueObject and (k == "Get" or k == "Wait") then
                return function(receiver, timeout)
                    if canonical(receiver) ~= canonical(object) then error("Arena Env: InstanceHandle receiver expected", 2) end
                    if k == "Wait" then
                        if timeout ~= nil and (type(timeout) ~= "number" or timeout < 0) then error("Arena Env: invalid InstanceHandle timeout", 2) end
                        emit("-- Arena Env: InstanceHandle:Wait returns immediately; no streaming is simulated")
                    end
                    local target = info.handleTarget[1]
                    local targetInfo = target and proxyInfo[canonical(target)]
                    if targetInfo and not targetInfo.destroyed then return target end
                    if k == "Wait" and timeout ~= 0 then
                        -- We cannot know when a missing streamed object arrives.
                        taskYielded = true
                    end
                    return nil
                end
            end
            if info.enumItem then
                if k == "Name" then return info.enumItem.name end
                if k == "EnumType" then return info.parent end
                if k == "Value" then
                    local value = enumValue(info.enumItem.enumType, info.enumItem.name)
                    if value ~= nil then return value end
                    fabricatedMembers += 1
                    return nil
                end
            end
            if info.enumType and k == "Name" then return info.enumType end
            do
                local typed = typedProperties[info.class]
                if typed then
                    local value = typed[k]
                    if value ~= nil then return value end
                end
            end
            if classWithMembers[info.class] and not info.valueObject and not info.serviceProxy then
                if strictMembers and (badlyShapedName(k) or not memberAllowed(info, k)) then unknownMember(info, k) end
                local preset = partDefault(k)
                if preset ~= nil then return preset end
            end
            if k == "X" or k == "Y" or k == "Z" then
                -- CFrame components are its position, not a separate field, so
                -- Position/CFrame assignments stay consistent for both spellings.
                if info.class == "CFrame" and info.valueObject and info.position then
                    local p = info.position
                    return k == "X" and p[1] or k == "Y" and p[2] or p[3]
                end
            end
            if info.class == "CFrame" and info.valueObject and info.rotation then
                local m = info.rotation
                if (k == "Position" or k == "p") and info.position then
                    return makeVector3(info.position[1], info.position[2], info.position[3])
                end
                if k == "LookVector" then return makeVector3(-m[3], -m[6], -m[9]) end
                if k == "RightVector" then return makeVector3(m[1], m[4], m[7]) end
                if k == "UpVector" then return makeVector3(m[2], m[5], m[8]) end
            end
            if info.class == "Vector3" and info.valueObject then
                local x, y, z = info.properties.X, info.properties.Y, info.properties.Z
                if k == "Magnitude" then return math.sqrt(x*x + y*y + z*z) end
                if k == "Unit" then
                    local magnitude = math.sqrt(x*x + y*y + z*z)
                    return makeVector3(x/magnitude, y/magnitude, z/magnitude)
                end
                if k == "Dot" or k == "Cross" then
                    return function(self, other)
                        local left, right = proxyInfo[self], proxyInfo[other]
                        if not left or left.class ~= "Vector3" or not left.valueObject or
                           not right or right.class ~= "Vector3" or not right.valueObject then
                            error("Arena Env: Vector3 method expects Vector3 values", 2)
                        end
                        local a, b = left.properties, right.properties
                        if k == "Dot" then return a.X*b.X + a.Y*b.Y + a.Z*b.Z end
                        return makeVector3(a.Y*b.Z-a.Z*b.Y, a.Z*b.X-a.X*b.Z, a.X*b.Y-a.Y*b.X)
                    end
                end
            end
            if info.class == "Players" and k == "LocalPlayer" and syntheticPlayerCount == 0 then return nil end
            if k == "ClassName" and info.class then return info.class end
            if k == "Name" then
                if info.class then return info.name or info.class end
                if type(path) == "string" then
                    local leaf = string.match(path, "%.([^%.]+)$")
                    if leaf then return leaf end
                end
            end
            if canonical(object) == game and k == "Workspace" then return workspace end
            if canonical(object) == game and k == "Players" then
                -- Both access forms share a synthetic service, not live data.
                -- This also supports ordinary GUI scripts outside PSU mode.
                if not serviceCache.Players then
                    serviceCache.Players = makeProxy("game.Players", "Players", game, "Players")
                    proxyInfo[serviceCache.Players].name = "Players"
                end
                return serviceCache.Players
            end
            local rootInfo = proxyInfo[canonical(object)]
            if rootInfo and rootInfo.treeTracked and type(k) == "string" and not instanceMethods[k] and
                not ((rootInfo.class == "Vector3Curve" or rootInfo.class == "EulerRotationCurve") and (k == "X" or k == "Y" or k == "Z")) then
                local child = findChild(object, function(_, value) return nameOf(value) == k end, false)
                if child then return child end
            end
            if not info.children[k] then
                local childClass = inferableChildClass[k]
                local parentClass = info.class
                local inferable = inferableParents[k] ~= nil and
                    ((k == "LocalPlayer" and parentClass == "Players") or
                     ((k == "Character" or k == "PlayerGui") and parentClass == "Player") or
                     (k == "Humanoid" and info.isCharacter == true))
                if not inferable then childClass = nil end
                if strictMembers and not info.valueObject and not info.serviceProxy and not inferable
                   and (badlyShapedName(k) or (classWithMembers[class] and not memberAllowed(info, k))) then
                    unknownMember(info, k)
                end
                info.children[k] = makeProxy(path .. access(k), childClass, object, k)
                if targetRunning and not simulatedMembers[k] then fabricatedMembers += 1 end
                if info.enumRoot then
                    proxyInfo[info.children[k]].enumType = k
                elseif info.enumType then
                    proxyInfo[info.children[k]].enumItem = {enumType = info.enumType, name = k}
                end
                if info.class == "Player" and k == "Character" then
                    proxyInfo[info.children[k]].isCharacter = true
                end
                if info.isCharacter and k == "Humanoid" then
                    proxyInfo[info.children[k]].class = "Humanoid"
                end
                if info.class == "Players" and k == "LocalPlayer" and profileName ~= "default" then
                    local playerInfo = proxyInfo[info.children[k]]
                    playerInfo.name = "LocalPlayer"
                    playerInfo.properties.Name, playerInfo.properties.DisplayName = "LocalPlayer", "LocalPlayer"
                    playerInfo.properties.UserId = 1001
                    playerInfo.present.Name, playerInfo.present.DisplayName, playerInfo.present.UserId = true, true, true
                end
            end
            local child = info.children[k]
            -- Functions an executor exposes are functions, not callable tables.
            -- A guard that reads `typeof(game.HttpGet)` must see "function", the
            -- same as in a real client.
            local curveAxisMethod = (info.class == "Vector3Curve" or info.class == "EulerRotationCurve") and
                (k == "X" or k == "Y" or k == "Z")
            if child ~= nil and (functionMembers[k] or curveAxisMethod) then
                local cached = functionWrappers[child]
                if not cached then
                    cached = function(receiver, ...)
                        if receiver == nil or receiver == object then
                            return child(object, ...)
                        end
                        return child(receiver, ...)
                    end
                    functionWrappers[child] = cached
                end
                return cached
            end
            return child
        end,
        __newindex = function(_, k, value)
            local rootInfo = proxyInfo[canonical(object)]
            local emitted = false
            if info.class == "FloatCurve" and k == "Length" then
                error("Arena Env: FloatCurve.Length is read-only", 2)
            elseif info.class == "EulerRotationCurve" and k == "RotationOrder" then
                local mode = proxyInfo[value]
                if not mode or not mode.enumItem or mode.enumItem.enumType ~= "RotationOrder" or not ({XYZ=true,XZY=true,YZX=true,YXZ=true,ZXY=true,ZYX=true})[mode.enumItem.name] then
                    error("Arena Env: invalid EulerRotationCurve rotation order", 2)
                end
                info.properties[k], info.present[k] = value, true
            elseif info.class == "FloatCurveKey" and info.valueObject and
                (k == "Time" or k == "Value" or k == "Interpolation" or k == "LeftTangent" or k == "RightTangent") then
                if k == "Interpolation" then
                    local mode = proxyInfo[value]
                    if not mode or not mode.enumItem or mode.enumItem.enumType ~= "KeyInterpolationMode" or not ({Linear=true,Constant=true,Cubic=true})[mode.enumItem.name] then
                        error("Arena Env: invalid FloatCurve interpolation mode", 2)
                    end
                    if mode.enumItem.name ~= "Cubic" then info.properties.RightTangent = nil end
                elseif (k == "LeftTangent" or k == "RightTangent") and value == nil then
                    -- nil represents an unset tangent.
                elseif type(value) ~= "number" then
                    error("Arena Env: FloatCurveKey property expects a number", 2)
                end
                if k == "RightTangent" and value ~= nil then
                    local mode = proxyInfo[info.properties.Interpolation]
                    if not mode or not mode.enumItem or mode.enumItem.name ~= "Cubic" then error("Arena Env: RightTangent requires cubic interpolation", 2) end
                end
                info.properties[k], info.present[k] = value, true
            elseif k == "Parent" and rootInfo and rootInfo.treeTracked then
                setParent(object, value)
            elseif (k == "Position" or k == "CFrame") and partClasses[info.class] and not info.valueObject then
                -- BasePart-style members are not independent in Roblox: writing
                -- either one moves the part. Keep both views of the same value so
                -- a script that assigns Position and reads CFrame (or the reverse)
                -- observes one coherent position.
                local partInfo = proxyInfo[canonical(object)]
                partInfo.properties, partInfo.present = partInfo.properties or {}, partInfo.present or {}
                if k == "Position" then
                    local p = proxyInfo[value]
                    if not p or p.class ~= "Vector3" or not p.valueObject then
                        error("Arena Env: simulated Position must be a Vector3", 2)
                    end
                    -- A position assignment keeps the existing rotation, as in
                    -- Roblox; the default rotation is the identity matrix.
                    local rotation = partInfo.rotation or {1, 0, 0, 0, 1, 0, 0, 0, 1}
                    local frame = cframeInstance(p.properties.X, p.properties.Y, p.properties.Z,
                        rotation, "CFrame.new(" .. arguments(p.properties.X, p.properties.Y, p.properties.Z) .. ")")
                    nativeSyncCFrame(object, value, frame)
                    emitted = true
                else
                    local f = proxyInfo[value]
                    if not f or f.class ~= "CFrame" or not f.valueObject or not f.position then
                        error("Arena Env: simulated CFrame must be a CFrame", 2)
                    end
                    local p = f.position
                    nativeSyncCFrame(object, makeVector3(p[1], p[2], p[3]), value)
                    emitted = true
                end
            else
                info.properties[k] = value
                info.present[k] = true
            end
            if not emitted then emitSet(path .. access(k), serialize(value), shapeOf(value)) end
        end,
        __tostring = function()
            if info.class == "InstanceHandle" and info.valueObject then
                local target = info.handleTarget[1]
                return target and (nameOf(target) or "nil") or "nil"
            end
            return path
        end,
        __eq = proxyEquals,
        __mul = function(left, right)
            local frame, other = proxyInfo[left], proxyInfo[right]
            if not frame or frame.class ~= "CFrame" or not frame.rotation then
                error("Arena Env: unsupported simulated multiplication", 2)
            end
            local position = frame.position or {0, 0, 0}
            if other and other.class == "Vector3" and other.valueObject then
                -- CFrame * Vector3 keeps the translation, as in Roblox.
                local p = other.properties
                local x, y, z = applyRotation(frame.rotation, p.X, p.Y, p.Z)
                return makeVector3(position[1] + x, position[2] + y, position[3] + z)
            end
            if other and other.class == "CFrame" and other.valueObject and other.position then
                -- CFrame * CFrame composes rotation and translation.
                local second = other.position
                local x, y, z = applyRotation(frame.rotation, second[1], second[2], second[3])
                return cframeInstance(position[1] + x, position[2] + y, position[3] + z,
                    composeRotation(frame.rotation, other.rotation),
                    "(" .. path .. " * " .. other.path .. ")")
            end
            error("Arena Env: unsupported simulated multiplication", 2)
        end,
        __call = function(_, ...)
            local args = table.pack(...)
            local method = info.parent ~= nil and args.n > 0 and proxyInfo[args[1]] ~= nil
                and canonical(args[1]) == canonical(info.parent)
                and type(info.key) == "string" and access(info.key) == "." .. info.key
            local start = method and 2 or 1
            local parts = arguments(table.unpack(args, start, args.n))
            -- Shared method proxies may have been created through another
            -- cloneref alias. Render the receiver actually passed by Lua.
            local callpath = method and (proxyInfo[args[1]].path .. ":" .. info.key) or path
            if method and info.key == "Disconnect" and proxyInfo[info.parent].class == "RBXScriptConnection" then
                local conn = proxyInfo[info.parent]
                conn.properties.Connected = false
                conn.present.Connected = true
                emit(callpath .. "(" .. parts .. ") --[[ simulated disconnect ]]")
                return nil
            end
            local name = fresh()
            -- The receiver of a method call (not the method proxy, and not the
            -- later `ownerInfo` binding): CFrame methods must be answered from
            -- the frame they were called on.
            local receiverInfo = method and proxyInfo[canonical(args[1])] or nil
            -- `receiverInfo` is the info for the receiver of a method call; a
            -- property read has no receiver, so this block is only entered when
            -- a CFrame method was actually invoked on a simulated CFrame.
            if receiverInfo and receiverInfo.class == "CFrame" and receiverInfo.valueObject and receiverInfo.position and type(info.key) == "string" then
                local operation = info.key
                local position = receiverInfo.position
                if operation == "ToObjectSpace" or operation == "ToWorldSpace" then
                    local target = proxyInfo[canonical(args[start])]
                    local intoFrame = operation == "ToObjectSpace"
                    if target and target.class == "CFrame" and target.valueObject and target.position then
                        local t, m = target.position, receiverInfo.rotation
                        local x, y, z
                        if intoFrame then
                            x, y, z = applyRotation(transposeRotation(m), t[1] - position[1], t[2] - position[2], t[3] - position[3])
                        else
                            x, y, z = applyRotation(m, t[1], t[2], t[3])
                            x, y, z = position[1] + x, position[2] + y, position[3] + z
                        end
                        return cframeInstance(x, y, z,
                            intoFrame and composeRotation(transposeRotation(m), target.rotation) or composeRotation(m, target.rotation),
                            callpath)
                    end
                    if target and target.class == "Vector3" and target.valueObject then
                        local p = target.properties
                        if intoFrame then
                            local x, y, z = applyRotation(transposeRotation(receiverInfo.rotation), p.X - position[1], p.Y - position[2], p.Z - position[3])
                            return makeVector3(x, y, z)
                        end
                        local x, y, z = applyRotation(receiverInfo.rotation, p.X, p.Y, p.Z)
                        return makeVector3(position[1] + x, position[2] + y, position[3] + z)
                    end
                    error("Arena Env: " .. operation .. " expects a simulated CFrame or Vector3", 2)
                end
                if operation == "Inverse" then
                    local x, y, z = applyRotation(transposeRotation(receiverInfo.rotation), -position[1], -position[2], -position[3])
                    return cframeInstance(x, y, z, transposeRotation(receiverInfo.rotation), callpath)
                end
                if operation == "PointToObjectSpace" or operation == "PointToWorldSpace" then
                    local target = proxyInfo[canonical(args[start])]
                    if not target or target.class ~= "Vector3" or not target.valueObject then
                        error("Arena Env: " .. operation .. " expects a simulated Vector3", 2)
                    end
                    local p = target.properties
                    if operation == "PointToObjectSpace" then
                        local x, y, z = applyRotation(transposeRotation(receiverInfo.rotation), p.X - position[1], p.Y - position[2], p.Z - position[3])
                        return makeVector3(x, y, z)
                    end
                    local x, y, z = applyRotation(receiverInfo.rotation, p.X, p.Y, p.Z)
                    return makeVector3(position[1] + x, position[2] + y, position[3] + z)
                end
                if operation == "VectorToObjectSpace" or operation == "VectorToWorldSpace" then
                    local target = proxyInfo[canonical(args[start])]
                    if not target or target.class ~= "Vector3" or not target.valueObject then
                        error("Arena Env: " .. operation .. " expects a simulated Vector3", 2)
                    end
                    local p = target.properties
                    local m = operation == "VectorToObjectSpace" and transposeRotation(receiverInfo.rotation) or receiverInfo.rotation
                    local x, y, z = applyRotation(m, p.X, p.Y, p.Z)
                    return makeVector3(x, y, z)
                end
                if operation == "Lerp" then
                    local target = proxyInfo[canonical(args[start])]
                    if not target or target.class ~= "CFrame" or not target.position then
                        error("Arena Env: CFrame:Lerp expects a simulated CFrame", 2)
                    end
                    local alpha = args[start + 1]
                    if alpha == nil then alpha = 0 end
                    if type(alpha) ~= "number" then error("Arena Env: CFrame:Lerp expects a number", 2) end
                    local t, out = target.position, {}
                    for i = 1, 3 do out[i] = position[i] + (t[i] - position[i]) * alpha end
                    local mixed = {}
                    for i = 1, 9 do mixed[i] = receiverInfo.rotation[i] + (target.rotation[i] - receiverInfo.rotation[i]) * alpha end
                    return cframeInstance(out[1], out[2], out[3], mixed, callpath)
                end
                if operation == "GetComponents" then
                    local m = receiverInfo.rotation
                    return position[1], position[2], position[3],
                           m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9]
                end
                if operation == "ToEulerAnglesXYZ" or operation == "ToOrientation" then
                    local m = receiverInfo.rotation
                    local y = math.asin(math.max(-1, math.min(1, m[3])))
                    local x = math.atan2(-m[6], m[9])
                    local z = math.atan2(-m[2], m[1])
                    return x, y, z
                end
                if operation == "RightVector" or operation == "UpVector" or operation == "LookVector" then
                    -- These are properties, not methods; report the real shape.
                    error("Arena Env: " .. operation .. " is a property, not a method", 2)
                end
            end
            if method and (proxyInfo[info.parent].reference or info.parent) == game
                and (info.key == "HttpGet" or info.key == "HttpGetAsync") then
                -- No network: use a per-call synthetic string which can be
                -- traced through loadstring without confusing unrelated code.
                httpCounter += 1
                local token = "\0ArenaEnvHttp:" .. httpCounter
                httpResults[token] = name
                emitCall(name, callpath, parts, " --[[ simulated response; not fetched ]]",
                    shapeOf(table.unpack(args, start, args.n)))
                return token
            end
            local callOwner = method and canonical(info.parent) or nil
            local callOwnerInfo = callOwner and proxyInfo[callOwner]
            if callOwnerInfo and callOwnerInfo.class == "EncodingService" then
                local operation = info.key
                if operation == "Base64Encode" or operation == "Base64Decode" then
                    local value = args[start]
                    if type(value) ~= "string" then error("Arena Env: EncodingService:" .. operation .. " expects a string", 2) end
                    local computed = operation == "Base64Encode" and base64Encode(value) or base64Decode(value)
                    emitCall(name, callpath, parts, " --[[ Base64 computed ]]", shapeOf(computed))
                    return computed
                end
                if operation == "CompressBuffer" or operation == "DecompressBuffer"
                   or operation == "GetDecompressedBufferSize" or operation == "ComputeStringHash"
                   or operation == "ComputeBufferHash" then
                    error("Arena Env: EncodingService:" .. operation .. " is not simulated; this environment has no Zstd or Roblox hash", 2)
                end
            end
            emitCall(name, callpath, parts, " --[[ simulated return ]]",
                shapeOf(table.unpack(args, start, args.n)))
            -- Record registrations, never call them during the baseline run.
            local seen = {}
            local function collect(value, position, depth)
                if type(value) == "function" then
                    if #callbacks >= 32 then callbackLimited = true; return end
                    local ok, src, line = pcall(debugInfo, value, "sl")
                    local fingerprint = callpath .. "|" .. position .. "|" .. (ok and tostring(src) or "?") .. "|" .. (ok and tostring(line) or "?")
                    if #fingerprint <= 4096 then
                        local signal = nil
                        if method and (info.key == "Connect" or info.key == "Once" or info.key == "ConnectParallel") and position == "1" then
                            signal = proxyInfo[info.parent].key
                        end
                        callbacks[#callbacks + 1] = {fn=value, fingerprint=fingerprint, signal=signal}
                    else callbackLimited = true end
                elseif type(value) == "table" and not proxyInfo[value] and not seen[value] and depth < 3 then
                    seen[value] = true
                    local n = 0
                    for k, v in next, value do
                        n += 1; if n > 150 then break end
                        if type(k) == "string" or type(k) == "number" or type(k) == "boolean" then
                            collect(v, position .. "/" .. type(k) .. ":" .. tostring(k), depth + 1)
                        end
                    end
                end
            end
            for i = start, args.n do collect(args[i], tostring(i-start+1), 0) end
            local resultClass = nil
            local owner = method and canonical(info.parent) or nil
            local ownerInfo = owner and proxyInfo[owner]
            -- Only the mock Players.LocalPlayer has a predefined PlayerGui.
            -- Return the same synthetic object as the property access, so GUI
            -- parenting and subsequent child lookups can use the instance tree.
            -- PSU's existing broader synthetic Player behavior is preserved.
            local playerParent = ownerInfo and proxyInfo[canonical(ownerInfo.parent)]
            local localPlayer = ownerInfo and ownerInfo.class == "Player" and ownerInfo.key == "LocalPlayer"
                and playerParent and playerParent.class == "Players"
            if ownerInfo and ownerInfo.class == "Player" and (localPlayer or __arena_psu_trace == true) and
                (info.key == "WaitForChild" or info.key == "FindFirstChild") and args[start] == "PlayerGui" then
                emit("-- Arena Env: simulated PlayerGui lookup; not a real Roblox child or wait")
                return owner.PlayerGui
            end
            if ownerInfo and ownerInfo.class == "Path2D" and ownerInfo.treeTracked and
                (info.key == "GetMaxControlPoints" or info.key == "SetControlPoints" or info.key == "GetControlPoints"
                 or info.key == "GetPositionOnCurve" or info.key == "GetTangentOnCurve"
                 or info.key == "GetLength" or info.key == "GetBoundingRect") then
                local result = path2dOperation(ownerInfo, info.key, table.unpack(args, start, args.n))
                -- Report calculated values without changing target behavior or
                -- pretending they came from a Roblox engine. A failed method
                -- produces no observed value, even when the target catches it.
                if info.key ~= "SetControlPoints" and info.key ~= "GetControlPoints" then
                    local value = arguments(result)
                    record({kind="observation", name=name, value=value,
                        text="-- Arena Env: simulated Path2D result " .. name .. " = " .. value})
                end
                return result
            end
            -- These client-side service probes return concrete booleans, not
            -- truthy proxy objects. This is a simulation, not a Roblox session.
            if ownerInfo and ownerInfo.class == "TextService" and info.key == "GetTextSize" then
                local text, size, font, bounds = args[start], args[start+1], args[start+2], args[start+3]
                local fontInfo, boundsInfo = proxyInfo[font], proxyInfo[bounds]
                if type(text) ~= "string" or #text > 65536 or type(size) ~= "number" or size <= 0 or size > 4096 or
                    not fontInfo or not fontInfo.enumItem or fontInfo.enumItem.enumType ~= "Font" or
                    not boundsInfo or boundsInfo.class ~= "Vector2" or not boundsInfo.valueObject then
                    error("Arena Env: unsupported simulated GetTextSize arguments", 2)
                end
                -- Font metrics influence decoders, so a guessed width could
                -- silently corrupt execution. The sandbox has no Roblox fonts.
                missingFontMetrics = true
                emit("-- Arena Env: GetTextSize is unavailable; Roblox font metrics are not simulated")
                error("Arena Env: TextService:GetTextSize requires unavailable Roblox font metrics", 2)
            end
            if ownerInfo and ownerInfo.class == "MaterialService" and
                (info.key == "SetBaseMaterialOverride" or info.key == "GetBaseMaterialOverride") then
                local material = proxyInfo[args[start]]
                local item = material and material.enumItem
                if not item or item.enumType ~= "Material" then error("Arena Env: expected Enum.Material", 2) end
                ownerInfo.materialOverrides = ownerInfo.materialOverrides or {}
                if info.key == "GetBaseMaterialOverride" then return ownerInfo.materialOverrides[item.name] or "" end
                local override = args[start+1]
                if type(override) ~= "string" or #override > 1024 then error("Arena Env: invalid material override", 2) end
                ownerInfo.materialOverrides[item.name] = override
                return nil
            end
            if ownerInfo and partClasses[ownerInfo.class] and
                (info.key == "IsPropertyModified" or info.key == "ResetPropertyToDefault") then
                local property = args[start]
                if type(property) ~= "string" then error("Arena Env: property name must be a string", 2) end
                local default = partDefaults[property]
                if default == nil then error("Arena Env: unsupported simulated property default", 2) end
                if info.key == "IsPropertyModified" then
                    return ownerInfo.present[property] == true and ownerInfo.properties[property] ~= default
                end
                ownerInfo.properties[property], ownerInfo.present[property] = default, true
                return nil
            end
            if ownerInfo and ownerInfo.class == "FloatCurve" and info.key == "SetKeys" then
                local input = args[start]
                if type(input) ~= "table" or proxyInfo[input] or #input > 1024 then
                    error("Arena Env: FloatCurve:SetKeys expects up to 1024 keys", 2)
                end
                local keys = {}
                for i = 1, #input do
                    local key = proxyInfo[canonical(input[i])]
                    if not key or key.class ~= "FloatCurveKey" or not key.valueObject then error("Arena Env: FloatCurveKey expected", 2) end
                    local mode = key.properties.Interpolation
                    local modeInfo = mode and proxyInfo[mode]
                    if mode ~= nil and (not modeInfo or not modeInfo.enumItem or modeInfo.enumItem.enumType ~= "KeyInterpolationMode" or not ({Linear=true, Constant=true, Cubic=true})[modeInfo.enumItem.name]) then
                        error("Arena Env: invalid FloatCurve interpolation mode", 2)
                    end
                    keys[#keys + 1] = {time=key.properties.Time, value=key.properties.Value, interpolation=mode,
                        leftTangent=key.properties.LeftTangent, rightTangent=key.properties.RightTangent, order=i}
                end
                table.sort(keys, function(a,b) return a.time == b.time and a.order < b.order or a.time < b.time end)
                local unique = {}
                for _, key in ipairs(keys) do
                    if #unique == 0 or unique[#unique].time ~= key.time then unique[#unique + 1] = key end
                end
                ownerInfo.keys = unique
                return #unique
            end
            if ownerInfo and ownerInfo.class == "FloatCurve" and info.key == "GetKeys" then
                local result = {}
                for i, key in ipairs(ownerInfo.keys or {}) do
                    result[i] = curveKeyCopy(key)
                end
                return result
            end
            if ownerInfo and ownerInfo.class == "FloatCurve" and info.key == "GetKeyAtIndex" then
                local index, keys = args[start], ownerInfo.keys or {}
                if type(index) ~= "number" or index % 1 ~= 0 or index < 1 or index > #keys then
                    error("Arena Env: FloatCurve key index out of range", 2)
                end
                local key = keys[index]
                return curveKeyCopy(key)
            end
            if ownerInfo and ownerInfo.class == "FloatCurve" and info.key == "GetKeyIndicesAtTime" then
                local t, keys = args[start], ownerInfo.keys or {}
                if type(t) ~= "number" then error("Arena Env: FloatCurve time must be a number", 2) end
                local left, right = math.min(1,#keys), #keys
                for i,key in ipairs(keys) do if key.time <= t then left = i end end
                for i,key in ipairs(keys) do if key.time >= t then right = i; break end end
                return {left,right}
            end
            if ownerInfo and ownerInfo.class == "FloatCurve" and info.key == "RemoveKeyAtIndex" then
                local index, count, keys = args[start], args[start+1] or 1, ownerInfo.keys or {}
                if type(index) ~= "number" or index % 1 ~= 0 or index < 1 or type(count) ~= "number" or count % 1 ~= 0 or count < 0 then
                    error("Arena Env: invalid FloatCurve key range", 2)
                end
                local removed = 0
                while removed < count and index <= #keys do table.remove(keys, index); removed += 1 end
                return removed
            end
            if ownerInfo and ownerInfo.class == "FloatCurve" and info.key == "InsertKey" then
                local key = proxyInfo[canonical(args[start])]
                if not key or key.class ~= "FloatCurveKey" or not key.valueObject then error("Arena Env: FloatCurveKey expected", 2) end
                local mode = key.properties.Interpolation
                local modeInfo = mode and proxyInfo[mode]
                if mode ~= nil and (not modeInfo or not modeInfo.enumItem or modeInfo.enumItem.enumType ~= "KeyInterpolationMode" or not ({Linear=true, Constant=true, Cubic=true})[modeInfo.enumItem.name]) then
                    error("Arena Env: invalid FloatCurve interpolation mode", 2)
                end
                ownerInfo.keys = ownerInfo.keys or {}
                local keys = ownerInfo.keys
                local time, value = key.properties.Time, key.properties.Value
                local snapshot = {time=time,value=value,interpolation=mode,leftTangent=key.properties.LeftTangent,rightTangent=key.properties.RightTangent}
                for i, existing in ipairs(keys) do
                    if existing.time == time then keys[i] = snapshot; return {false,i} end
                    if existing.time > time then
                        if #keys >= 1024 then instanceLimited = true; error("Arena Env: FloatCurve key limit", 2) end
                        table.insert(keys,i,snapshot); return {true,i}
                    end
                end
                if #keys >= 1024 then instanceLimited = true; error("Arena Env: FloatCurve key limit", 2) end
                table.insert(keys,snapshot)
                return {true,#keys}
            end
            if ownerInfo and ownerInfo.class == "FloatCurve" and info.key == "GetValueAtTime" then
                local t, keys = args[start], ownerInfo.keys or {}
                if type(t) ~= "number" then error("Arena Env: FloatCurve time must be a number", 2) end
                local value = curveValue(keys, t)
                recordCurveSample("FloatCurve:GetValueAtTime", t, {value}, 1)
                return value
            end
            if ownerInfo and ownerInfo.class == "EulerRotationCurve" and info.key == "GetAnglesAtTime" then
                local t = args[start]
                if type(t) ~= "number" then error("Arena Env: EulerRotationCurve time must be a number", 2) end
                local result = {}
                for i, axis in ipairs({"X", "Y", "Z"}) do
                    local curve = curveAxis(owner, axis)
                    local keys = curve and proxyInfo[curve].keys or {}
                    result[i] = curveValue(keys, t)
                end
                recordCurveSample("EulerRotationCurve:GetAnglesAtTime", t, result, 3)
                return result
            end
            if ownerInfo and ownerInfo.class == "EulerRotationCurve" and info.key == "GetRotationAtTime" then
                local t = args[start]
                if type(t) ~= "number" then error("Arena Env: EulerRotationCurve time must be a number", 2) end
                local values = {}
                for _, axis in ipairs({"X", "Y", "Z"}) do
                    local curve = curveAxis(owner, axis)
                    values[axis] = curveValue(curve and proxyInfo[curve].keys or {}, t) or 0
                end
                local rotationOrder = ownerInfo.properties.RotationOrder
                local orderInfo = rotationOrder and proxyInfo[rotationOrder]
                local order = orderInfo and orderInfo.enumItem and orderInfo.enumItem.enumType == "RotationOrder" and orderInfo.enumItem.name or (rotationOrder == nil and "XYZ" or nil)
                if not order or not ({XYZ=true,XZY=true,YZX=true,YXZ=true,ZXY=true,ZYX=true})[order] then
                    error("Arena Env: invalid EulerRotationCurve rotation order", 2)
                end
                local x,y,z=values.X,values.Y,values.Z
                local cx,sx,cy,sy,cz,sz=math.cos(x),math.sin(x),math.cos(y),math.sin(y),math.cos(z),math.sin(z)
                local axes = {X={1,0,0,0,cx,-sx,0,sx,cx},Y={cy,0,sy,0,1,0,-sy,0,cy},Z={cz,-sz,0,sz,cz,0,0,0,1}}
                local matrix=composeRotation(composeRotation(axes[string.sub(order,1,1)],axes[string.sub(order,2,2)]),axes[string.sub(order,3,3)])
                curveLimited = true
                emit("-- Arena Env: EulerRotationCurve rotation uses simulated floating-point CFrame math")
                recordCurveSample("EulerRotationCurve:GetRotationAtTime matrix", t, matrix, 9)
                return cframeInstance(0,0,0,matrix,"CFrame.new(" .. arguments(0,0,0,table.unpack(matrix)) .. ")")
            end
            if ownerInfo and ownerInfo.class == "Vector3Curve" and info.key == "GetValueAtTime" then
                local t = args[start]
                if type(t) ~= "number" then error("Arena Env: Vector3Curve time must be a number", 2) end
                local result = {}
                for i, axis in ipairs({"X","Y","Z"}) do
                    local curve = curveAxis(owner, axis)
                    local keys = curve and proxyInfo[curve].keys or {}
                    result[i] = curveValue(keys, t)
                end
                recordCurveSample("Vector3Curve:GetValueAtTime", t, result, 3)
                return result
            end
            if ownerInfo and (ownerInfo.class == "Vector3Curve" or ownerInfo.class == "EulerRotationCurve") and
                (info.key == "X" or info.key == "Y" or info.key == "Z") then
                if ownerInfo.destroyed then error("Arena Env: destroyed curve", 2) end
                local curve = curveAxis(owner, info.key)
                if not curve then
                    if trackedCount >= 1024 then instanceLimited = true; error("Arena Env: mock instance limit reached", 2) end
                    curve = makeProxy(name, "FloatCurve")
                    local curveInfo = proxyInfo[curve]
                    curveInfo.treeTracked, curveInfo.name = true, info.key
                    trackedCount += 1
                    setParent(curve, owner)
                end
                return curve
            end
            if ownerInfo and ownerInfo.class == "TweenService" and info.key == "SmoothDamp" then
                -- Approximate critically damped spring for numeric and Vector3
                -- inputs only; no real frame clock or Roblox engine is involved.
                local current, target, velocity = args[start], args[start+1], args[start+2]
                local smooth, maxSpeed, dt = args[start+3], args[start+4], args[start+5]
                if type(smooth) ~= "number" or smooth <= 0 or
                    (maxSpeed ~= nil and (type(maxSpeed) ~= "number" or maxSpeed < 0)) or
                    (dt ~= nil and (type(dt) ~= "number" or dt < 0)) then
                    error("Arena Env: invalid SmoothDamp parameters", 2)
                end
                maxSpeed, dt = maxSpeed or math.huge, dt or (1/60)
                local function components(value)
                    if type(value) == "number" then return {value}, false end
                    local p = proxyInfo[canonical(value)]
                    if p and p.class == "Vector3" and p.valueObject then
                        return {p.properties.X,p.properties.Y,p.properties.Z}, true
                    end
                    error("Arena Env: unsupported SmoothDamp value type", 2)
                end
                local a, vector = components(current)
                local b, targetVector = components(target)
                local v, velocityVector = components(velocity)
                if vector ~= targetVector or vector ~= velocityVector then error("Arena Env: mismatched SmoothDamp value types", 2) end
                local omega = 2 / math.max(smooth, 0.0001)
                local x = omega * dt
                local decay = 1 / (1 + x + 0.48*x*x + 0.235*x*x*x)
                local delta, sum = {}, 0
                for i=1,#a do delta[i] = a[i]-b[i]; sum += delta[i]*delta[i] end
                local bound, magnitude = maxSpeed * smooth, math.sqrt(sum)
                if magnitude > bound and magnitude > 0 then
                    for i=1,#a do delta[i] *= bound / magnitude end
                end
                local out, nextVelocity, dot = {}, {}, 0
                for i=1,#a do
                    local temp = (v[i]+omega*delta[i])*dt
                    nextVelocity[i] = (v[i]-omega*temp)*decay
                    out[i] = a[i]-delta[i]+(delta[i]+temp)*decay
                    dot += (b[i]-a[i])*(out[i]-b[i])
                end
                if dot > 0 then for i=1,#a do out[i], nextVelocity[i] = b[i], 0 end end
                emit("-- Arena Env: SmoothDamp uses a numerical approximation and a simulated frame time")
                if vector then return makeVector3(out[1],out[2],out[3]), makeVector3(nextVelocity[1],nextVelocity[2],nextVelocity[3]) end
                return out[1], nextVelocity[1]
            end
            if ownerInfo and ownerInfo.class == "RunService" then
                if info.key == "IsClient" or info.key == "IsRunning" then return true end
                if info.key == "IsServer" or info.key == "IsStudio" then return false end
                if info.key == "IsA" then
                    local wanted = args[start]
                    if type(wanted) ~= "string" then error("Arena Env: class name must be a string", 2) end
                    return wanted == "RunService" or wanted == "Instance"
                end
            end
            -- ReplicatedFirst and ReplicatedStorage directly inherit Instance.
            -- A fabricated truthy IsA return makes anti-tamper checks and
            -- ordinary branching wrong even if the call itself was recorded.
            if ownerInfo and not ownerInfo.treeTracked and
                (ownerInfo.class == "ReplicatedFirst" or ownerInfo.class == "ReplicatedStorage") and info.key == "IsA" then
                local wanted = args[start]
                if type(wanted) ~= "string" then error("Arena Env: class name must be a string", 2) end
                return wanted == ownerInfo.class or wanted == "Instance"
            end
            if ownerInfo and (owner == game or owner == workspace) and info.key == "IsA" then
                local wanted = args[start]
                if type(wanted) ~= "string" then error("Arena Env: class name must be a string", 2) end
                if owner == game then return wanted == "DataModel" or wanted == "ServiceProvider" or wanted == "Instance" end
                return wanted == "Workspace" or wanted == "Model" or wanted == "PVInstance" or wanted == "Instance"
            end
            if ownerInfo and ownerInfo.isCharacter and (info.key == "FindFirstChildOfClass" or info.key == "FindFirstChild" or info.key == "WaitForChild") and args[start] == "Humanoid" then
                -- Preserve the pre-existing synthetic player character case,
                -- including after a constructed child is parented to it.
                return info.parent.Humanoid
            end
            if ownerInfo and ownerInfo.treeTracked and instanceMethods[info.key] then
                local operation = info.key
                if operation == "GetChildren" then
                    local result = {}
                    for i, child in ipairs(ownerInfo.instanceChildren) do result[i] = child end
                    return result
                elseif operation == "GetDescendants" then
                    return descendants(owner)
                elseif operation == "FindFirstChild" or operation == "WaitForChild" then
                    local wanted = args[start]
                    if type(wanted) ~= "string" then error("Arena Env: child name must be a string", 2) end
                    -- WaitForChild does not wait or fire events in this simulation.
                    if operation == "WaitForChild" then emit("-- Arena Env: simulated WaitForChild returns immediately") end
                    return findChild(owner, function(_, child) return nameOf(child) == wanted end,
                                     operation == "FindFirstChild" and args[start + 1] == true)
                elseif operation == "FindFirstChildOfClass" or operation == "FindFirstChildWhichIsA" then
                    local wanted = args[start]
                    if type(wanted) ~= "string" then error("Arena Env: class name must be a string", 2) end
                    return findChild(owner, function(childInfo)
                        if operation == "FindFirstChildOfClass" then return childInfo.class == wanted end
                        return mockIsA(childInfo, wanted)
                    end, operation == "FindFirstChildWhichIsA" and args[start + 1] == true)
                elseif operation == "IsA" then
                    return mockIsA(ownerInfo, args[start])
                elseif operation == "IsDescendantOf" then
                    local wanted = canonical(args[start])
                    if not proxyInfo[wanted] then error("Arena Env: ancestor must be a mock instance", 2) end
                    local current = ownerInfo.instanceParent
                    while current do
                        if current == wanted then return true end
                        current = proxyInfo[current].instanceParent
                    end
                    return false
                elseif operation == "SetAttribute" or operation == "GetAttribute" then
                    local key = args[start]
                    if type(key) ~= "string" then error("Arena Env: invalid attribute name", 2) end
                    if #key > 1024 then instanceLimited = true; error("Arena Env: attribute name limit", 2) end
                    if operation == "GetAttribute" then return ownerInfo.attributes[key] end
                    local value = args[start + 1]
                    local valueType = type(value)
                    local valueInfo = proxyInfo[value]
                    if valueInfo and valueInfo.class and not valueInfo.valueObject then
                        value = makeInstanceHandle(value)
                        valueInfo = proxyInfo[value]
                    end
                    local isHandle = valueInfo and valueInfo.class == "InstanceHandle" and valueInfo.valueObject
                    if not isHandle and valueType ~= "nil" and valueType ~= "string" and valueType ~= "number" and valueType ~= "boolean" then
                        error("Arena Env: unsupported simulated attribute value", 2)
                    end
                    if valueType == "string" and #value > 4096 then instanceLimited = true; error("Arena Env: attribute size limit", 2) end
                    if value ~= nil and ownerInfo.attributes[key] == nil then
                        local count = 0
                        for _ in next, ownerInfo.attributes do count += 1 end
                        if count >= 128 then instanceLimited = true; error("Arena Env: attribute count limit", 2) end
                    end
                    ownerInfo.attributes[key] = value
                    return nil
                elseif operation == "GetAttributes" then
                    local copy = {}
                    for k, value in next, ownerInfo.attributes do copy[k] = value end
                    return copy
                elseif operation == "Destroy" then
                    local all = descendants(owner)
                    for i = #all, 1, -1 do
                        local child = all[i]
                        setParent(child, nil)
                        proxyInfo[child].destroyed = true
                    end
                    setParent(owner, nil)
                    ownerInfo.destroyed = true
                    return nil
                end
            end
            if method and info.key == "GetService" and canonical(info.parent) == game and type(args[start]) == "string" then
                local service = args[start]
                if serviceCache[service] then return serviceCache[service] end
                if service == "Workspace" then
                    serviceCache[service] = workspace
                    return workspace
                end
                if service == "EncodingService" then
                    local encoding = makeProxy("game:GetService(\"EncodingService\")", "EncodingService")
                    proxyInfo[encoding].serviceProxy = true
                    serviceCache[service] = encoding
                    return encoding
                end
                if not modelledServices[service] then fabricatedServices += 1 end
                local result = makeProxy(name, service)
                proxyInfo[result].name = service
                -- A simulated service has no member list here, so unknown names
                -- stay permissive instead of being rejected or guessed.
                proxyInfo[result].serviceProxy = true
                serviceCache[service] = result
                return result
            end
            if info.key == "GetPlayers" and method and proxyInfo[info.parent].class == "Players" then
                -- Profile-controlled synthetic players, never live Roblox values.
                local players = {}
                for i = 1, syntheticPlayerCount do
                    local player
                    if i == 1 then
                        player = info.parent.LocalPlayer
                    else
                        local parentInfo = proxyInfo[info.parent]
                        parentInfo.playerCache = parentInfo.playerCache or {}
                        if not parentInfo.playerCache[i] then
                            parentInfo.playerCache[i] = makeProxy(parentInfo.path .. ".Player" .. i, "Player", info.parent, "Player" .. i)
                        end
                        player = parentInfo.playerCache[i]
                    end
                    if player then
                        local pi = proxyInfo[player]
                        if profileName ~= "default" then
                            local playerName = i == 1 and "LocalPlayer" or ("ArenaPlayer" .. i)
                            pi.name = playerName
                            pi.properties.Name, pi.properties.DisplayName = playerName, playerName
                            pi.properties.UserId = i == 1 and 1001 or (1000 + i)
                            pi.present.Name, pi.present.DisplayName, pi.present.UserId = true, true, true
                        end
                        players[#players + 1] = player
                    end
                end
                return players
            end
            if info.key == "Connect" or info.key == "Once" or info.key == "ConnectParallel" then resultClass = "RBXScriptConnection" end
            local result = makeProxy(name, resultClass)
            if resultClass == "RBXScriptConnection" then
                proxyInfo[result].properties.Connected = true
                proxyInfo[result].present.Connected = true
            end
            return result
        end,
    })
    return object
end
game = makeProxy("game", "DataModel")
workspace = makeProxy("workspace", "Workspace")
proxyInfo[workspace].treeTracked = true
local script = makeProxy("script", "LocalScript")
local instance = {}
instance.new = function(class, parent)
    if type(class) ~= "string" or #class > 256 then error("Arena Env: invalid mock instance class", 2) end
    if not apiClasses[class] then fabricatedClasses += 1 end
    if trackedCount >= 1024 then instanceLimited = true; error("Arena Env: mock instance limit reached", 2) end
    local name = fresh()
    local args = parent ~= nil and arguments(class, parent) or arguments(class)
    emitCall(name, "Instance.new", args, " --[[ simulated instance ]]", shapeOf(class))
    local obj = makeProxy(name, class)
    proxyInfo[obj].treeTracked = true
    trackedCount += 1
    setParent(obj, parent)
    return obj
end
local vector = {}
makeVector3 = function(x, y, z)
    if x == nil then x = 0 end
    if y == nil then y = 0 end
    if z == nil then z = 0 end
    if type(x) ~= "number" or type(y) ~= "number" or type(z) ~= "number" then error("Vector3.new expects numbers", 2) end
    local path = "Vector3.new(" .. arguments(x, y, z) .. ")"
    local v = makeProxy(path, "Vector3")
    local props = proxyInfo[v].properties
    proxyInfo[v].valueObject = true
    props.X, props.Y, props.Z = x, y, z
    proxyInfo[v].present.X, proxyInfo[v].present.Y, proxyInfo[v].present.Z = true, true, true
    return v
end
vector.new = makeVector3
setmetatable(vector, {__index = function(_, key)
    if key == "zero" then return makeVector3(0, 0, 0) end
    if key == "one" then return makeVector3(1, 1, 1) end
    if key == "xAxis" then return makeVector3(1, 0, 0) end
    if key == "yAxis" then return makeVector3(0, 1, 0) end
    if key == "zAxis" then return makeVector3(0, 0, 1) end
end})
-- A small set of value constructors used by UI scripts. Values are simulated,
-- not complete Roblox implementations; unsupported operations still fail.
local function checkedNumber(value, name)
    if value == nil then return 0 end
    if type(value) ~= "number" then error(name .. " expects numbers", 3) end
    return value
end
local function valueProxy(path, class, properties)
    local value = makeProxy(path, class)
    local info = proxyInfo[value]
    info.valueObject = true
    for key, item in pairs(properties) do info.properties[key] = item; info.present[key] = true end
    return value
end
-- Bounded CFrame subset: a 3x3 rotation and a translation, in Lua numbers.
-- Composition, inverse, point/vector transforms and the common vector
-- accessors are simulated; orthonormalization and Roblox float32 rounding are
-- not, and unsupported constructors fail instead of guessing a result.
local cframe = {}
local function cframeValue(x, y, z, m, description)
    local frame = valueProxy(description, "CFrame", {})
    local info = proxyInfo[frame]
    info.position = {x, y, z}
    info.rotation = m
    return frame
end
cframeInstance = cframeValue
local function checkFramePosition(value, name)
    local info = proxyInfo[value]
    if not info or info.class ~= "Vector3" or not info.valueObject then
        error("Arena Env: " .. name .. " expects a simulated Vector3 position", 3)
    end
    return {info.properties.X, info.properties.Y, info.properties.Z}
end
local identityFor = function() return {1, 0, 0, 0, 1, 0, 0, 0, 1} end
local function eulerMatrix(x, y, z)
    local cx, sx, cy, sy, cz, sz = math.cos(x), math.sin(x), math.cos(y), math.sin(y), math.cos(z), math.sin(z)
    return {
        cy*cz, -cy*sz, sy,
        cx*sz+sx*sy*cz, cx*cz-sx*sy*sz, -sx*cy,
        sx*sz-cx*sy*cz, sx*cz+cx*sy*sz, cx*cy,
    }
end
composeRotation = function(a, b)
    local out = {}
    for row = 0, 2 do
        for column = 1, 3 do
            out[row*3 + column] = a[row*3 + 1]*b[column] + a[row*3 + 2]*b[3 + column] + a[row*3 + 3]*b[6 + column]
        end
    end
    return out
end
transposeRotation = function(m)
    return {m[1], m[4], m[7], m[2], m[5], m[8], m[3], m[6], m[9]}
end
applyRotation = function(m, x, y, z)
    return m[1]*x + m[2]*y + m[3]*z,
           m[4]*x + m[5]*y + m[6]*z,
           m[7]*x + m[8]*y + m[9]*z
end
local function checkFrame(value, name)
    local info = proxyInfo[value]
    if not info or info.class ~= "CFrame" or not info.valueObject or not info.position then
        error("Arena Env: " .. name .. " expects a simulated CFrame", 3)
    end
    return info
end
cframe.new = function(x, y, z)
    x, y, z = checkedNumber(x, "CFrame.new"), checkedNumber(y, "CFrame.new"), checkedNumber(z, "CFrame.new")
    return cframeValue(x, y, z, identityFor(),
        "CFrame.new(" .. arguments(x, y, z) .. ")")
end
cframe.fromEulerAnglesXYZ = function(x, y, z)
    x, y, z = checkedNumber(x, "CFrame.fromEulerAnglesXYZ"), checkedNumber(y, "CFrame.fromEulerAnglesXYZ"), checkedNumber(z, "CFrame.fromEulerAnglesXYZ")
    return cframeValue(0, 0, 0, eulerMatrix(x, y, z),
        "CFrame.fromEulerAnglesXYZ(" .. arguments(x, y, z) .. ")")
end
cframe.Angles = cframe.fromEulerAnglesXYZ
cframe.fromEulerAnglesYXZ = function(y, x, z)
    return cframe.fromEulerAnglesXYZ(x, y, z)
end
cframe.fromAxisAngle = function(axis, angle)
    local a = proxyInfo[axis]
    if not a or a.class ~= "Vector3" or not a.valueObject then
        error("Arena Env: CFrame.fromAxisAngle expects a simulated Vector3 axis", 2)
    end
    local ux, uy, uz = a.properties.X, a.properties.Y, a.properties.Z
    local length = math.sqrt(ux*ux + uy*uy + uz*uz)
    if length == 0 then error("Arena Env: CFrame.fromAxisAngle needs a non-zero axis", 2) end
    ux, uy, uz = ux/length, uy/length, uz/length
    angle = checkedNumber(angle, "CFrame.fromAxisAngle")
    local c, s, t = math.cos(angle), math.sin(angle), 1 - math.cos(angle)
    return cframeValue(0, 0, 0, {
        t*ux*ux + c, t*ux*uy - s*uz, t*ux*uz + s*uy,
        t*ux*uy + s*uz, t*uy*uy + c, t*uy*uz - s*ux,
        t*ux*uz - s*uy, t*uy*uz + s*ux, t*uz*uz + c,
    }, "CFrame.fromAxisAngle(" .. arguments(axis, angle) .. ")")
end
cframe.fromMatrix = function(position, right, up)
    local p, r, u = checkFramePosition(position, "CFrame.fromMatrix"), proxyInfo[right], proxyInfo[up]
    if not r or r.class ~= "Vector3" or not r.valueObject or not u or u.class ~= "Vector3" or not u.valueObject then
        error("Arena Env: CFrame.fromMatrix expects simulated Vector3 columns", 2)
    end
    local rx, ry, rz = r.properties.X, r.properties.Y, r.properties.Z
    local ux, uy, uz = u.properties.X, u.properties.Y, u.properties.Z
    -- Roblox's third column is RightVector × UpVector.
    local bx, by, bz = ry*uz - rz*uy, rz*ux - rx*uz, rx*uy - ry*ux
    return cframeValue(p[1], p[2], p[3], {
        rx, ux, bx,
        ry, uy, by,
        rz, uz, bz,
    }, "CFrame.fromMatrix(" .. arguments(position, right, up) .. ")")
end
cframe.lookAt = function(origin, target, up)
    local o, t = checkFramePosition(origin, "CFrame.lookAt"), checkFramePosition(target, "CFrame.lookAt")
    local fx, fy, fz = t[1] - o[1], t[2] - o[2], t[3] - o[3]
    local length = math.sqrt(fx*fx + fy*fy + fz*fz)
    if length == 0 then error("Arena Env: CFrame.lookAt needs distinct points", 2) end
    fx, fy, fz = fx/length, fy/length, fz/length
    local ux, uy, uz = 0, 1, 0
    local upInfo = up ~= nil and proxyInfo[up] or nil
    if up ~= nil then
        if not upInfo or upInfo.class ~= "Vector3" or not upInfo.valueObject then
            error("Arena Env: CFrame.lookAt up vector must be a simulated Vector3", 2)
        end
        ux, uy, uz = upInfo.properties.X, upInfo.properties.Y, upInfo.properties.Z
    end
    -- Right = forward × up, then Up = Right × forward.
    local rx, ry, rz = fy*uz - fz*uy, fz*ux - fx*uz, fx*uy - fy*ux
    local rlen = math.sqrt(rx*rx + ry*ry + rz*rz)
    if rlen == 0 then error("Arena Env: CFrame.lookAt up vector is parallel to the look direction", 2) end
    rx, ry, rz = rx/rlen, ry/rlen, rz/rlen
    local nx, ny, nz = ry*fz - rz*fy, rz*fx - rx*fz, rx*fy - ry*fx
    return cframeValue(o[1], o[2], o[3], {
        rx, nx, -fx,
        ry, ny, -fy,
        rz, nz, -fz,
    }, "CFrame.lookAt(" .. arguments(origin, target, up) .. ")")
end
cframe.LookAt = cframe.lookAt
local vector2 = {}
vector2.new = function(x, y)
    x, y = checkedNumber(x, "Vector2.new"), checkedNumber(y, "Vector2.new")
    return valueProxy("Vector2.new(" .. arguments(x, y) .. ")", "Vector2", {X=x, Y=y})
end
setmetatable(vector2, {__index = function(_, key)
    if key == "zero" then return valueProxy("Vector2.zero", "Vector2", {X=0, Y=0}) end
    if key == "one" then return valueProxy("Vector2.one", "Vector2", {X=1, Y=1}) end
end})
local udim = {}
udim.new = function(scale, offset)
    scale, offset = checkedNumber(scale, "UDim.new"), checkedNumber(offset, "UDim.new")
    return valueProxy("UDim.new(" .. arguments(scale, offset) .. ")", "UDim", {Scale=scale, Offset=offset})
end
local udim2 = {}
local function makeUDim2(path, xs, xo, ys, yo)
    return valueProxy(path, "UDim2", {X=udim.new(xs, xo), Y=udim.new(ys, yo)})
end
udim2.new = function(xs, xo, ys, yo)
    xs, xo, ys, yo = checkedNumber(xs, "UDim2.new"), checkedNumber(xo, "UDim2.new"), checkedNumber(ys, "UDim2.new"), checkedNumber(yo, "UDim2.new")
    return makeUDim2("UDim2.new(" .. arguments(xs, xo, ys, yo) .. ")", xs, xo, ys, yo)
end
udim2.fromScale = function(x, y)
    x, y = checkedNumber(x, "UDim2.fromScale"), checkedNumber(y, "UDim2.fromScale")
    return makeUDim2("UDim2.fromScale(" .. arguments(x, y) .. ")", x, 0, y, 0)
end
udim2.fromOffset = function(x, y)
    x, y = checkedNumber(x, "UDim2.fromOffset"), checkedNumber(y, "UDim2.fromOffset")
    return makeUDim2("UDim2.fromOffset(" .. arguments(x, y) .. ")", 0, x, 0, y)
end

-- A deliberately narrow, two-point cubic Path2D model: all coordinates must
-- be finite offsets. It is not Roblox layout; scaled coordinates and longer
-- paths are rejected rather than guessed. Values are copied on set/get.
local function pathOffset(value)
    local info = proxyInfo[value]
    if not info or info.class ~= "UDim2" or not info.valueObject then error("Arena Env: expected simulated UDim2", 3) end
    local xi, yi = proxyInfo[info.properties.X], proxyInfo[info.properties.Y]
    if not xi or not yi or xi.class ~= "UDim" or yi.class ~= "UDim" or
       xi.properties.Scale ~= 0 or yi.properties.Scale ~= 0 then error("Arena Env: Path2D supports offset-only points", 3) end
    local x, y = xi.properties.Offset, yi.properties.Offset
    if type(x) ~= "number" or type(y) ~= "number" or x ~= x or y ~= y or math.abs(x) > 1000000 or math.abs(y) > 1000000 then
        error("Arena Env: Path2D coordinate limit", 3)
    end
    return {x, y}
end
local function pathPoint(data)
    local pos, left, right = udim2.fromOffset(data[1][1], data[1][2]), udim2.fromOffset(data[2][1], data[2][2]), udim2.fromOffset(data[3][1], data[3][2])
    local obj = valueProxy("Path2DControlPoint.new(" .. arguments(pos, left, right) .. ")", "Path2DControlPoint", {Position=pos, LeftTangent=left, RightTangent=right})
    proxyInfo[obj].point = data
    return obj
end
local pathControlPoint = {}
pathControlPoint.new = function(position, left, right)
    return pathPoint({pathOffset(position), pathOffset(left), pathOffset(right)})
end
local function copyPoint(data)
    return {{data[1][1],data[1][2]}, {data[2][1],data[2][2]}, {data[3][1],data[3][2]}}
end
local function curveCoefficients(points, axis)
    local a, b = points[1], points[2]
    local p0, p3 = a[1][axis], b[1][axis]
    local p1, p2 = p0 + a[3][axis], p3 + b[2][axis]
    return p0, p1, p2, p3
end
local function curveAt(points, t, axis)
    local p0,p1,p2,p3 = curveCoefficients(points, axis)
    local u=1-t
    return u*u*u*p0 + 3*u*u*t*p1 + 3*u*t*t*p2 + t*t*t*p3
end
local function tangentAt(points, t, axis)
    local p0,p1,p2,p3 = curveCoefficients(points, axis)
    local u=1-t
    return 3*(u*u*(p1-p0) + 2*u*t*(p2-p1) + t*t*(p3-p2))
end
local function curveBounds(points, axis)
    local p0,p1,p2,p3 = curveCoefficients(points, axis)
    local lo, hi = math.min(p0,p3), math.max(p0,p3)
    local a, b, c = -p0+3*p1-3*p2+p3, 2*(p0-2*p1+p2), p1-p0
    local function include(t)
        if t > 0 and t < 1 then local n=curveAt(points,t,axis); lo=math.min(lo,n); hi=math.max(hi,n) end
    end
    if math.abs(a) < 1e-12 then
        if math.abs(b) >= 1e-12 then include(-c/b) end
    else
        local d=b*b-4*a*c
        if d >= 0 then local root=math.sqrt(d); include((-b+root)/(2*a)); include((-b-root)/(2*a)) end
    end
    return lo, hi
end
path2dOperation = function(info, operation, ...)
    if operation == "GetMaxControlPoints" then return 2 end
    local arg = ...
    if operation == "SetControlPoints" then
        if type(arg) ~= "table" or proxyInfo[arg] or getmetatable(arg) ~= nil then error("Arena Env: expected plain Path2D points", 2) end
        local count = 0
        for key in next, arg do
            if key ~= 1 and key ~= 2 then error("Arena Env: Path2D supports exactly two points", 2) end
            count += 1
        end
        local a, b = proxyInfo[rawget(arg,1)], proxyInfo[rawget(arg,2)]
        if count ~= 2 or not a or not b or not a.point or not b.point then error("Arena Env: Path2D supports exactly two control points", 2) end
        info.pathPoints = {copyPoint(a.point),copyPoint(b.point)}
        emit("-- Arena Env: Path2D uses a simulated two-point offset-only cubic curve")
        return nil
    end
    local points = info.pathPoints
    if not points then error("Arena Env: Path2D control points not configured", 2) end
    if operation == "GetControlPoints" then return {pathPoint(copyPoint(points[1])),pathPoint(copyPoint(points[2]))} end
    if operation == "GetPositionOnCurve" or operation == "GetTangentOnCurve" then
        if type(arg) ~= "number" or arg ~= arg or arg < 0 or arg > 1 then error("Arena Env: Path2D parameter must be in [0,1]", 2) end
        if operation == "GetPositionOnCurve" then return udim2.fromOffset(curveAt(points,arg,1),curveAt(points,arg,2)) end
        return vector2.new(tangentAt(points,arg,1),tangentAt(points,arg,2))
    end
    if operation == "GetLength" then
        -- Polygonal numerical approximation, not the exact engine result.
        local total, x, y = 0, curveAt(points,0,1), curveAt(points,0,2)
        for i=1,128 do
            local xx, yy = curveAt(points,i/128,1), curveAt(points,i/128,2)
            total += math.sqrt((xx-x)^2+(yy-y)^2); x,y=xx,yy
        end
        emit("-- Arena Env: Path2D curve length uses a 128-segment approximation")
        return total
    end
    local minx,maxx=curveBounds(points,1)
    local miny,maxy=curveBounds(points,2)
    local min, max = vector2.new(minx,miny), vector2.new(maxx,maxy)
    return valueProxy("Rect.new(" .. arguments(minx,miny,maxx,maxy) .. ")", "Rect", {Min=min, Max=max})
end
local color = {}
local function makeColor(r, g, b, constructor, ...)
    if type(r) ~= "number" or type(g) ~= "number" or type(b) ~= "number" then error("Color3 expects numbers", 3) end
    local object = makeProxy("Color3." .. constructor .. "(" .. arguments(...) .. ")", "Color3")
    local info = proxyInfo[object]
    info.properties.R, info.properties.G, info.properties.B = r, g, b
    info.present.R, info.present.G, info.present.B = true, true, true
    return object
end
color.new = function(r, g, b)
    if r == nil then r = 0 end
    if g == nil then g = 0 end
    if b == nil then b = 0 end
    return makeColor(r, g, b, "new", r, g, b)
end
color.fromRGB = function(r, g, b)
    if type(r) ~= "number" or type(g) ~= "number" or type(b) ~= "number" then error("Color3.fromRGB expects numbers", 2) end
    return makeColor(r / 255, g / 255, b / 255, "fromRGB", r, g, b)
end
partDefaults.Color = color.fromRGB(163, 162, 165)
-- `Random` and `BrickColor` are Roblox globals a payload reaches for by name. A
-- virtualised script that decodes its own lookup names failed with
-- "attempt to call a nil value" inside its dispatch loop because these two were
-- absent, so the state table it built was missing entries. Both are simulated
-- and deterministic: the same seed produces the same sequence on every run.
local random = {}
local function makeRandom(seed)
    local seedValue = tonumber(seed)
    if seedValue == nil then seedValue = 12345 end
    local state = math.fmod(math.abs(math.floor(seedValue)), 4294967296)
    if state == 0 then state = 2463534242 end
    local object = {ClassName = "Random"}
    local function nextState()
        -- xorshift32: exact in double precision, unlike a 64-bit multiply.
        state = bit32.bxor(state, bit32.lshift(state, 13))
        state = bit32.bxor(state, bit32.rshift(state, 17))
        state = bit32.bxor(state, bit32.lshift(state, 5))
        return state
    end
    function object.NextInteger(self, minimum, maximum)
        if minimum == nil then minimum = 0 end
        if maximum == nil then maximum = 1 end
        local span = maximum - minimum + 1
        if span <= 0 then error("Random:NextInteger called with an empty range", 2) end
        return minimum + (nextState() % span)
    end
    function object.NextNumber(self, minimum, maximum)
        if minimum == nil then minimum = 0 end
        if maximum == nil then maximum = 1 end
        return minimum + (nextState() / 4294967296) * (maximum - minimum)
    end
    function object.NextUnitVector(self)
        return makeVector3(nextState() / 4294967296 * 2 - 1,
            nextState() / 4294967296 * 2 - 1, nextState() / 4294967296 * 2 - 1)
    end
    object.Clone = function() return makeRandom(state) end
    return object
end
random.new = function(seed) return makeRandom(seed) end

local brickColor = {}
-- A bounded sample of the Roblox palette: enough for a payload that names a
-- few colours, and each entry carries the fields those call sites read.
local brickPalette = {
    {"Really red", 21, 255, 0, 0},
    {"Bright red", 21, 196, 40, 28},
    {"Really blue", 23, 0, 32, 96},
    {"Bright blue", 23, 13, 105, 172},
    {"Bright green", 37, 75, 151, 75},
    {"Dark green", 28, 40, 127, 71},
    {"Really black", 1003, 27, 42, 53},
    {"White", 1004, 242, 243, 243},
    {"Medium stone grey", 194, 163, 162, 165},
    {"Reddish brown", 192, 105, 64, 40},
}
local brickByName, brickByNumber = {}, {}
for index, entry in ipairs(brickPalette) do
    local record = {name = entry[1], number = entry[2], r = entry[3], g = entry[4], b = entry[5], index = index}
    brickByName[entry[1]] = record
    brickByNumber[entry[2]] = record
end
local function makeBrickColor(record)
    return {
        ClassName = "BrickColor",
        Name = record.name,
        Number = record.number,
        r = record.r, g = record.g, b = record.b,
        Color = makeColor(record.r / 255, record.g / 255, record.b / 255, "fromRGB", record.r, record.g, record.b),
    }
end
brickColor.new = function(value, g, b)
    if type(value) == "string" then
        local record = brickByName[value]
        -- An unknown name resolves to the neutral grey Roblox itself uses
        -- rather than raising, because payloads name many colours.
        return makeBrickColor(record or brickByNumber[194])
    elseif type(value) == "number" and g == nil then
        return makeBrickColor(brickByNumber[value] or brickByNumber[194])
    elseif type(value) == "number" and type(g) == "number" and type(b) == "number" then
        return makeBrickColor({name = "Custom", number = 0, r = value, g = g, b = b})
    end
    return makeBrickColor(brickByNumber[194])
end
brickColor.palette = function(index)
    if type(index) ~= "number" then error("BrickColor.palette expects a number", 2) end
    local entry = brickPalette[((math.floor(index) - 1) % #brickPalette) + 1]
    return makeBrickColor({name = entry[1], number = entry[2], r = entry[3], g = entry[4], b = entry[5]})
end
brickColor.Random = function() return brickColor.palette(1) end

env = {}
for _, k in ipairs({"assert","error","ipairs","next","pairs","pcall","xpcall","select","tonumber","tostring","type","unpack","rawequal","rawget","rawset","getmetatable","setmetatable","getfenv","setfenv","math","string","table","coroutine","utf8","bit32","buffer","debug","os"}) do
    env[k] = base[k]
end
env._VERSION = "Luau"
env._G = env
local nameHookName = base.__arena_name_hook_name
if base.__arena_name_logger == true and type(nameHookName) == "string"
   and string.match(nameHookName, "^__arena_name_logger_[a-f0-9]+$") then
    env[nameHookName] = function(name, line, sourceKind)
        if type(name) ~= "string" or #name > 120 or type(line) ~= "number" or line < 1 then return end
        if nameLoggerEntries >= 10000 then nameLoggerLimited = true; return end
        nameLoggerEntries += 1
        local origin = sourceKind == "dynamic" and "dynamic" or "input"
        local readable = string.gsub(name, "[\\r\\n]", " ")
        record({kind="name_call", name=readable, path=origin, value=tostring(math.floor(line)),
            note="executed function entry; inferred name, not proven original identifier",
            text="-- Names Logger: executed " .. readable .. " at " .. origin .. ":" .. tostring(math.floor(line))})
    end
end
local rawGetfenv = getfenv
env.getfenv = function(value)
    local result
    if value == 0 then result = env
    else
        local targetValue = value
        if targetValue == nil then targetValue = 2
        elseif type(targetValue) == "number" then targetValue += 1 end
        result = rawGetfenv(targetValue)
        if result == base then result = env end
    end
    if __arena_psu_trace == true then
        -- Do not stringify attacker-controlled objects or infer hidden names.
        local arg = value == nil and "nil" or (type(value) == "number" and number(value) or "<other>")
        record({kind="environment_call", name="getfenv", args=arg,
            note=rawequal(result, env) and "simulated environment" or "other environment",
            text="-- PSU logger: getfenv(" .. arg .. ") observed"})
    end
    return result
end
local emptyHandleIdentity = {}
makeInstanceHandle = function(target)
    local canonicalTarget = target ~= nil and canonical(target) or nil
    local targetInfo = canonicalTarget and proxyInfo[canonicalTarget]
    if canonicalTarget ~= nil and (not targetInfo or not targetInfo.class or targetInfo.valueObject) then
        error("Arena Env: InstanceHandle expects a mock instance or nil", 2)
    end
    local identity = emptyHandleIdentity
    if targetInfo then
        if not targetInfo.handleIdentity then targetInfo.handleIdentity = {} end
        identity = targetInfo.handleIdentity
    end
    local handle = makeProxy("InstanceHandle.new(" .. arguments(target) .. ")", "InstanceHandle")
    local info = proxyInfo[handle]
    info.valueObject, info.handleIdentity = true, identity
    info.handleTarget = setmetatable({canonicalTarget}, {__mode="v"})
    return handle
end
env.InstanceHandle = {new = makeInstanceHandle}
env.FloatCurveKey = {new = function(time, value, interpolation)
    if type(time) ~= "number" or type(value) ~= "number" then error("Arena Env: FloatCurveKey expects time and value", 2) end
    if interpolation == nil then interpolation = env.Enum.KeyInterpolationMode.Cubic end
    local mode = proxyInfo[interpolation]
    if not mode or not mode.enumItem or mode.enumItem.enumType ~= "KeyInterpolationMode" or not ({Linear=true,Constant=true,Cubic=true})[mode.enumItem.name] then
        error("Arena Env: invalid FloatCurve interpolation mode", 2)
    end
    local key = makeProxy("FloatCurveKey.new(" .. arguments(time,value,interpolation) .. ")", "FloatCurveKey")
    local info = proxyInfo[key]
    info.valueObject = true
    info.properties.Time, info.properties.Value, info.properties.Interpolation = time, value, interpolation
    info.present.Time, info.present.Value, info.present.Interpolation = true, true, true
    return key
end}
env.game, env.workspace, env.script = game, workspace, script
env.Game, env.Workspace, env.shared = game, workspace, {}
-- `vector` is the Luau library name (Luau 0.6xx+). A guarded script reads
-- `vector`, `buffer`, `bit32` and friends while building its whitelist; when
-- `vector` is absent the script indexes nil and the guard aborts before it can
-- be observed. Roblox exposes it as Vector3, so the same table is published
-- under both names.
env.Instance, env.Vector3, env.Color3 = instance, vector, color
env.vector = vector
env.Random, env.BrickColor = random, brickColor
env.Vector2, env.UDim, env.UDim2, env.CFrame = vector2, udim, udim2, cframe
env.Path2DControlPoint = pathControlPoint
if __arena_psu_trace == true then
    -- Narrow UI value mocks for PSU tracing only. They are not Roblox values;
    -- reject unsupported forms rather than manufacture plausible data.
    env.ColorSequenceKeypoint = {new=function(time, value)
        local colorInfo = proxyInfo[value]
        if type(time) ~= "number" or time ~= time or time < 0 or time > 1 or not colorInfo or colorInfo.class ~= "Color3" then
            error("Arena Env: unsupported simulated ColorSequenceKeypoint", 2)
        end
        local expression = "ColorSequenceKeypoint.new(" .. arguments(time, value) .. ")"
        record({kind="invoke",name="ColorSequenceKeypoint.new",args=arguments(time,value),note="simulated value"})
        return valueProxy(expression, "ColorSequenceKeypoint", {Time=time, Value=value})
    end}
    env.ColorSequence = {new=function(points)
        if type(points) ~= "table" or proxyInfo[points] or #points < 2 or #points > 32 then
            error("Arena Env: unsupported simulated ColorSequence", 2)
        end
        local copy, previous = {}, -1
        for i=1,#points do
            local item=points[i]
            local info=proxyInfo[item]
            if not info or info.class ~= "ColorSequenceKeypoint" or info.properties.Time <= previous then
                error("Arena Env: unsupported simulated ColorSequence keypoints", 2)
            end
            previous=info.properties.Time; copy[i]=item
        end
        if proxyInfo[copy[1]].properties.Time ~= 0 or previous ~= 1 then
            error("Arena Env: unsupported simulated ColorSequence endpoints", 2)
        end
        local expression = "ColorSequence.new(" .. arguments(points) .. ")"
        record({kind="invoke",name="ColorSequence.new",args=arguments(points),note="simulated value"})
        return valueProxy(expression, "ColorSequence", {Keypoints=copy})
    end}
end
env.Enum = makeProxy("Enum", nil)
proxyInfo[env.Enum].enumRoot = true
partDefaults.Material = env.Enum.Material.Plastic
partDefaults.TopSurface, partDefaults.BottomSurface = env.Enum.SurfaceType.Smooth, env.Enum.SurfaceType.Smooth

local tweenInfo = {}
tweenInfo.new = function(time, easingStyle, easingDirection, repeatCount, reverses, delayTime)
    local seconds = tonumber(time)
    if seconds == nil then error("TweenInfo.new expects a number of seconds", 2) end
    return valueProxy("TweenInfo.new(" .. arguments(seconds, easingStyle, easingDirection, repeatCount, reverses, delayTime) .. ")", "TweenInfo",
        {Time = seconds, EasingStyle = easingStyle, EasingDirection = easingDirection,
         RepeatCount = tonumber(repeatCount) or 0, Reverses = reverses == true, DelayTime = tonumber(delayTime) or 0})
end
env.TweenInfo = tweenInfo
env.tick = function() return clockEpoch + virtualTime end
env.time = env.tick
-- Both legacy spellings report simulated elapsed session time, never host time.
env.elapsedTime = function() return virtualTime end
env.ElapsedTime = function() return virtualTime end
env.collectgarbage = function(option)
    if option == "count" then return 0 end
    return 0
end
-- An allowlist, not a copy. The interpreter's `os` is four clock functions
-- today, but a copy would hand a new one (`execute`, `getenv`, `remove`) to the
-- script the day the runtime grows it, silently and without a test failing.
local simulatedOs = {}
for _, k in ipairs({"clock", "time", "date", "difftime"}) do
    if (base.os or {})[k] ~= nil then simulatedOs[k] = base.os[k] end
end
simulatedOs.clock = function() return virtualTime end
simulatedOs.time = function(dateTable)
    if dateTable ~= nil then return base.os.time(dateTable) end
    return math.floor(clockEpoch + virtualTime)
end
simulatedOs.date = function(format, timestamp)
    return base.os.date(format, timestamp or math.floor(clockEpoch + virtualTime))
end
env.os = simulatedOs
env.getgenv = function()
    if __arena_psu_trace == true then
        record({kind="environment_call", name="getgenv", args="", note="simulated environment", text="-- PSU logger: getgenv() observed"})
    end
    return env
end
env.cloneref = function(value)
    local info = proxyInfo[value]
    if not info then return value end
    local name = fresh()
    local clone = makeProxy(name, info.class, info.parent, info.key)
    local copy = proxyInfo[clone]
    copy.properties, copy.present, copy.children = info.properties, info.present, info.children
    copy.name, copy.reference = info.name, info.reference or value
    emit("local " .. name .. " = cloneref(" .. info.path .. ") --[[ simulated reference ]]")
    return clone
end
env.compareinstances = function(a, b)
    local ia, ib = proxyInfo[a], proxyInfo[b]
    return (ia and ia.reference or a) == (ib and ib.reference or b)
end

-- An executor surface is opt-in, and it exists because of a specific failure: a
-- protected wrapper asks which client it is in before it decodes anything, and a
-- missing name ends the run with an empty trace. The names and signatures below
-- follow the published UNC/sUNC list that executors are measured against; every
-- answer is simulated inside this recorder, and the trace's first line says so.
-- This is an impersonated profile for observation, not a client: nothing here
-- reaches Roblox, an executor, or a host, and no request leaves the process.
local executorName = __arena_executor_name
if type(executorName) == "string" and executorName ~= "" then
    local executorVersion = __arena_executor_version
    if type(executorVersion) ~= "string" or executorVersion == "" then executorVersion = "1.0.0" end
    emit("-- Arena Env: the executor surface answers as " .. quote(executorName) .. " "
        .. quote(executorVersion) .. "; this is a simulated profile for observing the file, "
        .. "not the client that name belongs to")
    -- A wrapper can call one of these in a retry loop. The first calls are printed,
    -- then a single line says the rest were not, so the trace stays readable instead
    -- of being a wall of the same comment.
    local simulatedSeen = {}
    local function simulated(name, detail)
        local count = (simulatedSeen[name] or 0) + 1
        simulatedSeen[name] = count
        if count <= 8 then
            record({kind="executor_call", name=name, args=detail or "", note="simulated; no real executor effect",
                text="-- Arena Env: " .. name .. "(" .. (detail or "") .. ") simulated"})
        elseif count == 9 then
            emit("-- Arena Env: further " .. name .. " calls are simulated and not printed")
        end
    end
    local function noop(name)
        return function()
            simulated(name)
            return nil
        end
    end
    -- Identity. Two answers, because both names appear in real scripts.
    env.identifyexecutor = function() return executorName, executorVersion end
    env.getexecutorname = function() return executorName, executorVersion end
    -- Closures and hooks. A hook is recorded and the original is returned: the
    -- caller keeps working, and the trace shows that a hook was asked for.
    env.checkcaller = function() return false end
    env.iscclosure = function() return false end
    env.islclosure = function(value) return type(value) == "function" end
    env.isexecutorclosure = function(value) return type(value) == "function" end
    env.checkclosure = env.isexecutorclosure
    env.newcclosure = function(fn) return fn end
    env.clonefunction = function(fn) return fn end
    env.restorefunction = function(fn) return fn end
    env.hookfunction = function(fn)
        simulated("hookfunction")
        return fn
    end
    env.replaceclosure = env.hookfunction
    env.hookmetamethod = function(object, name)
        simulated("hookmetamethod", quote(tostring(name)))
        local mt = getmetatable(object)
        return type(mt) == "table" and mt[name] or nil
    end
    env.getfunctionhash = function()
        simulated("getfunctionhash")
        return ""
    end
    env.getnamecallmethod = function() return nil end
    -- Metatable access is simulated through ordinary getmetatable, so locked
    -- mock roots stay locked. Write flags have no actual protection effect.
    env.getrawmetatable = function(value) return getmetatable(value) end
    env.setrawmetatable = function(value, mt)
        simulated("setrawmetatable")
        return (pcall(setmetatable, value, mt))
    end
    env.setreadonly = function() return true end
    env.isreadonly = function() return false end
    env.make_writeable = env.setreadonly
    -- A virtual filesystem: a wrapper that writes a key file or reads a config
    -- gets an answer it can branch on, and nothing touches the disk.
    local simulatedFiles, simulatedFolders = {}, {}
    local fileBytes, fileCount, folderCount = 0, 0, 0
    local function storeFile(filePath, data, append)
        local key, value = tostring(filePath), tostring(data)
        if #key > 1024 then error("Arena Env: simulated file path limit", 2) end
        local old = simulatedFiles[key]
        local size = (append and #(old or "") or 0) + #value
        if size > 2 * 1024 * 1024 or fileBytes - #(old or "") + size > 4 * 1024 * 1024 or (old == nil and fileCount >= 256) then
            error("Arena Env: simulated filesystem limit", 2)
        end
        if old == nil then fileCount += 1 end
        fileBytes = fileBytes - #(old or "") + size
        simulatedFiles[key] = append and ((old or "") .. value) or value
    end
    env.writefile = function(filePath, data)
        local key = tostring(filePath)
        if #key > 1024 then error("Arena Env: simulated file path limit", 2) end
        simulated("writefile", quote(key))
        storeFile(key, data, false)
    end
    env.appendfile = function(filePath, data)
        local key = tostring(filePath)
        if #key > 1024 then error("Arena Env: simulated file path limit", 2) end
        simulated("appendfile", quote(key))
        storeFile(key, data, true)
    end
    env.readfile = function(filePath)
        local key = tostring(filePath)
        if simulatedFiles[key] == nil then
            error("Arena Env: no simulated file at " .. key, 2)
        end
        return simulatedFiles[key]
    end
    env.isfile = function(filePath) return simulatedFiles[tostring(filePath)] ~= nil end
    env.isfolder = function(folderPath) return simulatedFolders[tostring(folderPath)] == true end
    env.makefolder = function(folderPath)
        local key = tostring(folderPath)
        if #key > 1024 or (not simulatedFolders[key] and folderCount >= 256) then
            error("Arena Env: simulated folder limit", 2)
        end
        if not simulatedFolders[key] then folderCount += 1 end
        simulatedFolders[key] = true
        return nil
    end
    env.delfolder = function(folderPath)
        local key = tostring(folderPath)
        if simulatedFolders[key] then folderCount -= 1 end
        simulatedFolders[key] = nil
        return nil
    end
    env.delfile = function(filePath)
        local key = tostring(filePath)
        local old = simulatedFiles[key]
        if old ~= nil then fileBytes -= #old; fileCount -= 1 end
        simulatedFiles[key] = nil
        return nil
    end
    env.listfiles = function(folderPath)
        local prefix, names, seen = tostring(folderPath), {}, {}
        if #prefix > 1024 then error("Arena Env: simulated file path limit", 2) end
        if prefix == "." then prefix = "" end
        if prefix ~= "" and string.sub(prefix, -1) ~= "/" then prefix ..= "/" end
        local function add(name)
            if string.sub(name, 1, #prefix) ~= prefix then return end
            local tail = string.sub(name, #prefix + 1)
            if tail == "" or string.find(tail, "/", 1, true) or seen[name] then return end
            seen[name] = true
            names[#names + 1] = name
        end
        for name in simulatedFiles do add(name) end
        for name in simulatedFolders do add(name) end
        table.sort(names)
        return names
    end
    env.loadfile = function(filePath)
        return env.loadstring(env.readfile(filePath), "=simulated-file")
    end
    -- Clipboard is an isolated bounded value, never the host clipboard. Do not
    -- echo clipboard contents in the metadata line.
    local simulatedClipboard = ""
    env.setclipboard = function(text)
        local value = tostring(text)
        if #value > 65536 then error("Arena Env: simulated clipboard limit", 2) end
        simulated("setclipboard", "bytes=" .. tostring(#value))
        simulatedClipboard = value
    end
    env.toclipboard = env.setclipboard
    env.getclipboard = function()
        simulated("getclipboard")
        return simulatedClipboard
    end
    -- No network is configured, so a request is recorded and answered as a
    -- failure rather than being invented or attempted.
    local function noNetwork(request)
        local url = ""
        if type(request) == "table" then
            url = tostring(request.Url or request.url or request.URL or "")
        end
        if #url > 2048 then url = string.sub(url, 1, 2048) .. "..." end
        simulated("request", quote(url))
        return {
            StatusCode = 0, StatusMessage = "Arena Env: no network", Body = "",
            Headers = {}, Success = false,
        }
    end
    env.request = noNetwork
    env.http_request = noNetwork
    env.syn = {request = noNetwork}
    env.http = {request = noNetwork}
    -- Base64 is real arithmetic, so it is implemented rather than stubbed: an
    -- encoded layer that decodes here reaches the loader above and is captured.
    local b64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    local function b64Encode(data)
        local text = tostring(data)
        local out, index = {}, 1
        while index <= #text do
            local a, b, c = string.byte(text, index, index + 2)
            local packed = a * 65536 + (b or 0) * 256 + (c or 0)
            out[#out + 1] = string.sub(b64Alphabet, math.floor(packed / 262144) % 64 + 1, math.floor(packed / 262144) % 64 + 1)
                .. string.sub(b64Alphabet, math.floor(packed / 4096) % 64 + 1, math.floor(packed / 4096) % 64 + 1)
                .. (b and string.sub(b64Alphabet, math.floor(packed / 64) % 64 + 1, math.floor(packed / 64) % 64 + 1) or "=")
                .. (c and string.sub(b64Alphabet, packed % 64 + 1, packed % 64 + 1) or "=")
            index += 3
        end
        return table.concat(out)
    end
    local function b64Decode(data)
        local clean = string.gsub(tostring(data), "[^%w%+/=]", "")
        local out = {}
        for block in string.gmatch(clean, "....") do
            local packed = 0
            for position = 1, 4 do
                local char = string.sub(block, position, position)
                local value = 0
                if char ~= "=" then
                    local found = string.find(b64Alphabet, char, 1, true)
                    if found then value = found - 1 end
                end
                packed = packed * 64 + value
            end
            out[#out + 1] = string.char(math.floor(packed / 65536) % 256)
            if string.sub(block, 3, 3) ~= "=" then out[#out + 1] = string.char(math.floor(packed / 256) % 256) end
            if string.sub(block, 4, 4) ~= "=" then out[#out + 1] = string.char(packed % 256) end
        end
        return table.concat(out)
    end
    env.base64_encode = b64Encode
    env.base64_decode = b64Decode
    env.base64 = {encode = b64Encode, decode = b64Decode}
    env.crypt = {base64encode = b64Encode, base64decode = b64Decode,
        base64_encode = b64Encode, base64_decode = b64Decode,
        base64 = {encode = b64Encode, decode = b64Decode}}
    env.lz4compress = function()
        simulated("lz4compress")
        return nil, "Arena Env: compression is not simulated"
    end
    env.lz4decompress = function()
        simulated("lz4decompress")
        return nil, "Arena Env: compression is not simulated"
    end
    -- Reflection and script introspection answer with what this recorder
    -- actually has: an empty list or nothing, never a fabricated script.
    env.getgc = function() return {} end
    env.getreg = function() return {} end
    env.getrenv = function() return env end
    env.getsenv = function() return env end
    env.getloadedmodules = function() return {} end
    env.getscripts = function() return {} end
    env.getrunningscripts = function() return {} end
    env.getnilinstances = function() return {} end
    env.getinstances = function() return {} end
    env.getconnections = function()
        simulated("getconnections")
        return {}
    end
    env.getcallbackvalue = function() return nil end
    env.getcallbackmember = function() return nil end
    env.getcallingscript = function() return nil end
    env.getscriptbytecode = function()
        simulated("getscriptbytecode")
        return nil, "Arena Env: script bytecode is not available here"
    end
    env.getscriptclosure = function() return nil end
    env.getscripthash = function() return "" end
    env.getscriptfromthread = function() return nil end
    env.filtergc = function() return {} end
    env.getthreadidentity = function() return 7 end
    env.setthreadidentity = function() return nil end
    env.setstackhidden = function() return nil end
    env.queue_on_teleport = function() return nil end
    local hiddenUi = nil
    env.gethui = function()
        simulated("gethui")
        if hiddenUi == nil then
            if trackedCount >= 1024 then instanceLimited = true; error("Arena Env: mock instance limit reached", 2) end
            local name = fresh()
            emitCall(name, "gethui", "", " --[[ simulated UI container ]]", "")
            hiddenUi = makeProxy(name, "Folder")
            proxyInfo[hiddenUi].treeTracked = true
            trackedCount += 1
        end
        return hiddenUi
    end
    env.getcustomasset = function()
        simulated("getcustomasset")
        return ""
    end
    -- Delta-specific observations from a public Gloop source snapshot. These are
    -- intentionally isolated stubs, not real Android/executor operations.
    if string.lower(executorName) == "delta" then
        local internalFiles, internalBytes, internalCount = {}, 0, 0
        env.writeinternal = function(pathValue, data)
            local key, value = tostring(pathValue), tostring(data)
            if #key > 1024 then error("Arena Env: simulated internal storage path limit", 2) end
            simulated("writeinternal", quote(key))
            local old = internalFiles[key]
            local size = #value
            if #key > 1024 or size > 1024 * 1024 or internalBytes - #(old or "") + size > 2 * 1024 * 1024 or (old == nil and internalCount >= 128) then
                error("Arena Env: simulated internal storage limit", 2)
            end
            if old == nil then internalCount += 1 end
            internalBytes = internalBytes - #(old or "") + size
            internalFiles[key] = value
        end
        env.readinternal = function(pathValue)
            local key = tostring(pathValue)
            if #key > 1024 then error("Arena Env: simulated internal storage path limit", 2) end
            simulated("readinternal", quote(key))
            return internalFiles[key]
        end
        env.gethwid = function()
            simulated("gethwid")
            return __arena_hwid or "ARENA-ENV-SIMULATED-HWID"
        end
        env.setfpscap = function(value)
            if type(value) ~= "number" then error("Arena Env: setfpscap expects a number", 2) end
            simulated("setfpscap", number(value))
        end
        local function keyInput(name)
            return function(key)
                if (type(key) == "string" and #key > 128) or (type(key) ~= "string" and type(key) ~= "number" and not proxyInfo[key]) then
                    error("Arena Env: " .. name .. " expects a simulated key", 2)
                end
                simulated(name, arguments(key))
            end
        end
        for _, name in ipairs({"keypress", "keyrelease", "keyclick"}) do env[name] = keyInput(name) end
        local function mouseInput(name, optional)
            return function(x, y)
                if (not optional or x ~= nil) and type(x) ~= "number" then error("Arena Env: " .. name .. " expects a number", 2) end
                if (not optional or y ~= nil) and type(y) ~= "number" then error("Arena Env: " .. name .. " expects a number", 2) end
                simulated(name, arguments(x, y))
            end
        end
        for _, name in ipairs({"mouse1press", "mouse1release", "mouse1click", "mouse2press", "mouse2release", "mouse2click"}) do env[name] = mouseInput(name, true) end
        for _, name in ipairs({"mousemoverel", "mousemoveabs"}) do env[name] = mouseInput(name, false) end
        env.mousescroll = function(amount)
            if type(amount) ~= "number" then error("Arena Env: mousescroll expects a number", 2) end
            simulated("mousescroll", number(amount))
        end
        env.decompile = function()
            simulated("decompile")
            return "-- Arena Env: decompile unavailable; no bytecode was recovered"
        end
    end
    -- Rendering and signals are simulated no-ops: a wrapper that guards on them
    -- continues, and the trace records that nothing was drawn or fired.
    env.isrenderobj = function() return false end
    env.cleardrawcache = noop("cleardrawcache")
    env.setrenderproperty = function()
        simulated("setrenderproperty")
        return nil
    end
    env.getrenderproperty = function() return nil end
    env.Drawing = {
        Fonts = {UI = 0, System = 1, Plex = 2, Monospace = 3},
        new = function(kind)
            simulated("Drawing.new", quote(tostring(kind)))
            return {Visible = false, Remove = function() return nil end}
        end,
    }
    env.cache = {
        iscached = function() return false end,
        invalidate = function() return nil end,
        replace = function() return true end,
    }
    env.WebSocket = {
        connect = function(url)
            simulated("WebSocket.connect", quote(tostring(url)))
            return nil, "Arena Env: no network"
        end,
    }
    for _, label in ipairs({"fireclickdetector", "fireproximityprompt", "firetouchinterest",
        "firesignal", "replicatesignal", "setrenderproperty"}) do
        if env[label] == nil then env[label] = noop(label) end
    end
end
env.loadstring = function(source, chunkName)
    local httpName = type(source) == "string" and httpResults[source] or nil
    if not httpName then
        if type(source) ~= "string" then return nil, "loadstring expects a string" end
        -- The JS bridge accepts Unicode, not arbitrary Lua byte strings. Refuse
        -- lossy conversion and unsafe control bytes instead of silently
        -- compiling different source or emitting a corrupt trace.
        if not validUtf8(source) or string.find(source, "[%z\1-\8\11\12\14-\31\127]") then
            emit("-- Arena Env: dynamic source contains unsupported binary bytes; not compiled")
            return nil, "Arena Env: binary dynamic source is unsupported"
        end
        local captured = string.sub(source, 1, 32768)
        while not validUtf8(captured) do captured = string.sub(captured, 1, -2) end
        local equals = "="
        while string.find(captured, "]" .. equals .. "]", 1, true) do equals ..= "=" end
        capturedSources += 1
        capturedDynamicSources += 1
        if #source > #captured then truncatedDynamicSources += 1 end
        record({kind="dynamic_capture", name="loadstring", shape="string:" .. tostring(#source),
            note=(#source > #captured and "excerpt truncated" or "complete capture") .. "; code may execute in simulation",
            text="--[" .. equals .. "[ Arena Env: source passed to loadstring; " .. (#source > #captured and "truncated" or "captured") .. "; dynamic code may execute\n" .. captured .. "\n]" .. equals .. "]"})
        local fn, err = compileDynamic(source)
        if not fn then
            emit("-- Arena Env: dynamic source failed to compile")
            return nil, err
        end
        -- Keep dynamic code in the same restricted simulated environment.
        setfenv(fn, env)
        return fn
    end
    local loadedName = fresh()
    local extra = chunkName ~= nil and (", " .. serialize(chunkName)) or ""
    capturedSources += 1
    remoteLoadAttempts += 1
    record({kind="remote_load", name=loadedName, path="loadstring", args=httpName .. extra,
        note="simulated remote response; not fetched", shape="remote-placeholder",
        text="local " .. loadedName .. " = loadstring(" .. httpName .. extra .. ") --[[ remote source not fetched ]]"})
    return function(...)
        local resultName = fresh()
        emit("local " .. resultName .. " = " .. loadedName .. "(" .. arguments(...) .. ") --[[ simulated loaded result ]]")
        return makeProxy(resultName, nil)
    end
end
local scheduledTasks, scheduledSequence = {}, 0
local cancelledTasks = {}
local runningTasks = false
local function runDueTasks()
    if runningTasks then return end
    runningTasks = true
    local ran = 0
    while ran < 64 do
        local found
        for i, item in ipairs(scheduledTasks) do
            if item.due <= virtualTime and (not found or item.due < scheduledTasks[found].due
                or (item.due == scheduledTasks[found].due and item.seq < scheduledTasks[found].seq)) then found = i end
        end
        if not found then break end
        local item = table.remove(scheduledTasks, found)
        ran += 1
        if cancelledTasks[item.fn] then
            emit("-- Arena Env: cancelled simulated task skipped")
        else
            local co = type(item.fn) == "thread" and item.fn or coroutine.create(item.fn)
            local result = table.pack(coroutine.resume(co, table.unpack(item.args, 1, item.args.n)))
            if not result[1] then
                taskErrors += 1
                emit("-- Arena Env: deterministic task error: " .. tostring(result[2]):gsub("[\r\n]+", " "))
            elseif coroutine.status(co) ~= "dead" then
                taskYielded = true
                emit("-- Arena Env: yielded task was not resumed by the simulated scheduler")
            end
        end
    end
    if #scheduledTasks > 0 and ran >= 64 then schedulerLimited = true; emit("-- Arena Env: deterministic scheduler task limit reached") end
    runningTasks = false
end
local function syntheticTask(label, fn, ...)
    if schedulerMode == "deterministic" then
        if type(fn) ~= "function" and type(fn) ~= "thread" then error("task." .. label .. " expects a function or thread", 2) end
        if #scheduledTasks >= 256 or scheduledSequence >= 4096 then
            schedulerLimited = true
            error("Arena Env: deterministic scheduler queue limit reached", 2)
        end
        scheduledSequence += 1
        local delay = label == "delay" and (select(1, ...) or 0) or 0
        local args = table.pack(...)
        if label == "delay" then args = table.pack(select(2, ...)) end
        table.insert(scheduledTasks, {due=virtualTime + math.max(0, tonumber(delay) or 0), seq=scheduledSequence, fn=fn, args=args})
        emit("-- Arena Env: deterministic task." .. label .. " queued at t=" .. number(virtualTime))
        if label == "spawn" then runDueTasks() end
        return fn
    end
    emit("-- Arena Env: simulated task." .. label .. " runs immediately; not Roblox scheduling")
    local co
    if type(fn) == "thread" then co = fn
    elseif type(fn) == "function" then co = coroutine.create(fn)
    else error("task." .. label .. " expects a function or thread", 2) end
    local resumed
    if label == "delay" then resumed = table.pack(coroutine.resume(co, select(2, ...)))
    else resumed = table.pack(coroutine.resume(co, ...)) end
    if not resumed[1] then
        taskErrors += 1
        local message = tostring(resumed[2]):gsub("[\r\n]+", " ")
        emit("-- Arena Env: simulated task error: " .. message)
    elseif coroutine.status(co) ~= "dead" then
        taskYielded = true
        emit("-- Arena Env: yielded task was not resumed by the simulated scheduler")
    end
    return co
end
env.task = {
    spawn = function(fn, ...) return syntheticTask("spawn", fn, ...) end,
    defer = function(fn, ...) return syntheticTask("defer", fn, ...) end,
    delay = function(delay, fn, ...) return syntheticTask("delay", fn, delay, ...) end,
    cancel = function(thread)
        if type(thread) ~= "thread" and type(thread) ~= "function" then error("task.cancel expects a thread", 2) end
        cancelledTasks[thread] = true
        for i = #scheduledTasks, 1, -1 do
            if scheduledTasks[i].fn == thread then table.remove(scheduledTasks, i) end
        end
        emit("-- Arena Env: task.cancel marked a simulated task; code already running is not preempted")
    end,
    synchronize = function() emit("-- Arena Env: task.synchronize has no parallel thread to switch to") end,
    desynchronize = function() emit("-- Arena Env: task.desynchronize does not start a parallel thread") end,
    wait = function(duration)
        if schedulerMode ~= "deterministic" then emit("-- Arena Env: simulated task.wait returns zero immediately"); return 0 end
        local delta = tonumber(duration) or clockStep
        if delta ~= delta or delta == math.huge or delta == -math.huge then delta = clockStep end
        delta = math.clamp(delta, 0, 3600)
        if virtualTime + delta > 86400 then delta = math.max(0, 86400 - virtualTime) end
        virtualTime += delta
        emit("-- Arena Env: simulated task.wait advanced virtual time by " .. number(delta))
        if schedulerMode == "deterministic" then runDueTasks() end
        return delta
    end,
}
-- Legacy Roblox scheduling names are bounded simulations, not a real scheduler.
-- In immediate mode callbacks run now and wait does not actually sleep.
env.spawn = function(fn)
    if type(fn) ~= "function" then error("spawn expects a function", 2) end
    emit("-- Arena Env: legacy spawn uses simulated task scheduling")
    syntheticTask("spawn", fn)
    return nil
end
env.wait = function(duration)
    emit("-- Arena Env: legacy wait uses simulated task timing; not a Roblox clock")
    local elapsed = env.task.wait(duration)
    return elapsed, clockEpoch + virtualTime
end
env.print = function(...) record({kind="invoke", name="print", args=arguments(...)}) end
env.warn = function(...) record({kind="invoke", name="warn", args=arguments(...)}) end
-- `newproxy` is a Lua 5.1 builtin that Roblox and executors still expose. Luau
-- removed it, so a protected script that allocates its state this way stopped
-- at "attempt to call a nil value" before the VM ever ran. The value is a
-- simulated userdata: an ordinary table whose type()/typeof() is reported as
-- userdata, matching the legacy environment.
local newproxyObjects = setmetatable({}, {__mode = "k"})
env.newproxy = function(withMeta)
    local object = {}
    newproxyObjects[object] = true
    if withMeta == true then setmetatable(object, {}) end
    return object
end
-- type() must agree with typeof(): a real newproxy value is userdata, and a
-- target that branches on `type(x) == "userdata"` would otherwise take a
-- different path here than in the legacy environment.
local newproxyBaseType = type
env.type = function(value)
    if newproxyObjects[value] then return "userdata" end
    return newproxyBaseType(value)
end
env.typeof = function(value)
    if newproxyObjects[value] then return "userdata" end
    local info = proxyInfo[value]
    if info then
        if info.class == "Vector3" or info.class == "Vector2" or info.class == "Color3" or info.class == "UDim" or info.class == "UDim2" or (info.class == "CFrame" and info.rotation) or
           ((info.class == "Rect" or info.class == "Path2DControlPoint") and info.valueObject) or
           (__arena_psu_trace == true and (info.class == "ColorSequence" or info.class == "ColorSequenceKeypoint")) then return info.class end
        if info.class == "RBXScriptConnection" or ((info.class == "FloatCurveKey" or info.class == "InstanceHandle") and info.valueObject) then return info.class end
        if info.class then return "Instance" end
        return "table"
    end
    return typeof(value)
end
-- PSU mode records only missing string globals. Ordinary lookups, rawget,
-- local variables and unexecuted branches are not observed. The metatable can
-- itself affect environment introspection; it does not fabricate executor APIs.
if __arena_psu_trace == true then
    -- Wrap only the exposed rawget, preserving its result/error and never
    -- inspecting arbitrary tables. This observes keys on this environment even
    -- when rawget bypasses its __index. It does change rawget function identity.
    env.rawget = function(...)
        local tableValue, key = ...
        local value = rawget(...)
        if rawequal(tableValue, env) then
            if type(key) == "string" and #key <= 512 and validUtf8(key) then
                local state = value == nil and "nil" or "non-nil"
                record({kind="global_raw_read", name=key, value=state,
                    note="rawget on simulated environment; value is not captured",
                    text="-- PSU logger: rawget simulated global " .. quote(key) .. " (" .. state .. ")"})
            else
                record({kind="note", text="-- PSU logger: rawget key omitted (non-string, binary or oversized)"})
            end
        end
        return value
    end
    setmetatable(env, {__index = function(_, key)
        if type(key) == "string" and #key <= 512 and validUtf8(key) then
            record({kind="global_missing", name=key, text="-- PSU logger: missing simulated global " .. quote(key)})
        else
            record({kind="note", text="-- PSU logger: missing non-string, binary or oversized global key omitted"})
        end
        return nil
    end})
end
-- Introspection facade. A payload that asks debug.info where a function came
-- from must not be told "arena-env": that string is this recorder's own source
-- and the strongest single tell an anti-dumper guard can read. Facades defined
-- here stand in for the natives they replace, so they report the native
-- metadata; the underlying functions and the sandbox are unchanged.
local nativeNames = {}
local debugFacade = {}
local function installInfoFacade()
    for key, value in pairs(base.debug) do debugFacade[key] = value end
    local function compatibleInfo(subject, options)
        -- Preserve stack-level semantics through this extra Lua call frame.
        if type(subject) == "number" then
            if subject < 1 then return debugInfo(subject, options) end
            return debugInfo(subject + 1, options)
        end
        local results = table.pack(debugInfo(subject, options)) -- validate arguments/options first
        -- Already-native closures keep their real metadata. Simulated facades
        -- defined in this recorder (`print`, `warn`, ...) are Lua functions whose
        -- real source line is inside arena-env; report them as the natives they
        -- stand in for instead of leaking the recorder's own line numbers.
        local sourceName = results[1]
        local name = nativeNames[subject]
        if not name and type(subject) == "function" and sourceName == "arena-env" then
            name = "?" end
        if name then
            local index = 1
            for i = 1, #options do
                local option = string.sub(options, i, i)
                if option == "s" then results[index] = "[C]"
                elseif option == "n" then results[index] = name
                elseif option == "l" then results[index] = -1 end
                index += option == "a" and 2 or 1
            end
        end
        return table.unpack(results, 1, results.n)
    end
    debugFacade.info = compatibleInfo
    nativeNames[compatibleInfo] = "info"
    nativeNames[env.getfenv] = "getfenv"
    nativeNames[env.getgenv] = "getgenv"
    nativeNames[env.loadstring] = "loadstring"
    env.debug = debugFacade
end
installInfoFacade()
if __arena_compat == true then
    -- The values remain tables, not real userdata. This deliberately changes
    -- only the type() result for two mock roots and simulated Vector3 values.
    local function compatibleType(value)
        if newproxyObjects[value] then return "userdata" end
        local info = proxyInfo[value]
        if value == game or value == workspace or (info and info.class == "Vector3" and info.valueObject) then
            return "userdata"
        end
        return type(value)
    end
    env.type = compatibleType
    nativeNames[compatibleType] = "type"
    -- Selected facades report native metadata, but are Lua closures internally.
    -- Do not let a target mutate their environments as though they were ordinary
    -- target closures: Luau's native setfenv rejects native function objects.
    local nativeSetfenv = setfenv
    local nativeType = type
    local function compatibleSetfenv(subject, newEnvironment)
        if nativeType(subject) == "function" and nativeNames[subject] then
            if nativeType(newEnvironment) ~= "table" then return nativeSetfenv(subject, newEnvironment) end
            error("'setfenv' cannot change environment of given object", 2)
        end
        if nativeType(subject) == "number" and subject > 0 then subject += 1 end
        return nativeSetfenv(subject, newEnvironment)
    end
    env.setfenv = compatibleSetfenv
    nativeNames[compatibleSetfenv] = "setfenv"
    emit("-- Arena Env COMPAT: debug.info reports selected simulated functions as native; altered behavior, not evidence of bypass or equivalent execution.")
    emit("-- Arena Env COMPAT: type() reports selected simulated objects and Vector3 values as userdata; values remain mocks.")
end
-- The loop budget is enforced from inside simulated loops; a target could
-- otherwise install its own debug hook and observe or replace that. Keep the
-- hook unreachable from the simulated environment, after any compat facade.
if __arena_no_sethook == true then
    local hookless = {}
    for key, value in pairs(env.debug or base.debug) do hookless[key] = value end
    hookless.sethook = nil
    env.debug = hookless
end
-- Named exactly as the injected call in the instrumented target. It is also
-- exposed in the environment so a target that captured it earlier still gets a
-- clear budget error instead of a nil-call error.
local reportProgress = __arena_report_progress
if type(reportProgress) == "function" then
    reportProgress("Hooking environment")
end
env.__step_budget = guard
setfenv(target, env)
targetRunning = true
if type(reportProgress) == "function" then
    reportProgress("Executing script")
end
__arena_report_progress = nil
local results = table.pack(pcall(target))
targetRunning = false
if schedulerMode == "deterministic" then
    runDueTasks()
    if #scheduledTasks > 0 then emit("-- Arena Env: " .. #scheduledTasks .. " deterministic task(s) remain queued beyond simulated time; not executed") end
end
if results[1] then
    if results.n > 1 then
        local parts = arguments(table.unpack(results, 2, results.n))
        emit("-- Arena Env: observed top-level return values")
        record({kind="return", values=parts})
    end
else
    local message = tostring(results[2]):gsub("[\r\n]+", " "):gsub("[%z\1-\8\11\12\14-\31]", "?")
    if string.find(message, "simulated loop budget exhausted", 1, true)
       or string.find(message, "output limit reached; the target was stopped", 1, true) then
        runStatus = "loop_budget"
        loopCut = true
        cutoffReason = "loop-budget"
    else
        runStatus = "runtime_error"
    end
    runError = string.sub(message, 1, 400)
    record({kind="error", text="-- Runtime error: " .. message})
end
local pendingTasks = #scheduledTasks
local observedCount = #events
local scenarioStart = #events
local exploreIndex = __arena_explore_index
if type(exploreIndex) == "number" then
    local callback = callbacks[exploreIndex]
    if callback and callback.fingerprint == __arena_explore_fingerprint then
        local signal = callback.signal
        local args = table.pack()
        local description = "unknown event, zero arguments"
        if signal == "PlayerAdded" or signal == "PlayerRemoving" then
            local player = makeProxy("game:GetService(\"Players\").LocalPlayer", "Player")
            local pi = proxyInfo[player]
            pi.name = "ArenaSyntheticPlayer"
            pi.properties.Name, pi.properties.DisplayName, pi.properties.UserId = pi.name, pi.name, 1001
            pi.present.Name, pi.present.DisplayName, pi.present.UserId = true, true, true
            args = table.pack(player)
            description = "synthetic Player"
        elseif signal == "CharacterAdded" or signal == "CharacterRemoving" then
            local character = makeProxy("workspace.ArenaSyntheticCharacter", "Model")
            proxyInfo[character].isCharacter = true
            args = table.pack(character)
            description = "synthetic Character model"
        elseif signal == "Heartbeat" or signal == "RenderStepped" then
            args = table.pack(clockStep)
            description = "synthetic delta time"
        elseif signal == "Stepped" then
            args = table.pack(virtualTime, clockStep)
            description = "synthetic time and delta time"
        elseif signal == "Touched" or signal == "TouchEnded" then
            args = table.pack(makeProxy("workspace.ArenaSyntheticPart", "Part"))
            description = "synthetic Part"
        elseif signal == "InputBegan" or signal == "InputEnded" or signal == "InputChanged" then
            local input = makeProxy("ArenaSyntheticInput", "InputObject")
            local ii = proxyInfo[input]
            ii.properties.UserInputType, ii.properties.KeyCode = env.Enum.UserInputType.Keyboard, env.Enum.KeyCode.Space
            ii.present.UserInputType, ii.present.KeyCode = true, true
            args = table.pack(input, false)
            description = "synthetic InputObject and gameProcessed=false"
        end
        emit("-- Arena Env: isolated synthetic callback; " .. description .. "; event did not fire")
        local result = table.pack(pcall(callback.fn, table.unpack(args, 1, args.n)))
        if not result[1] then
            local message = tostring(result[2]):gsub("[\r\n]+", " "):gsub("[%z\1-\8\11\12\14-\31]", "?")
            emit("-- Arena Env: synthetic callback error: " .. message)
        end
    else
        emit("-- Arena Env: synthetic callback skipped: replay registration changed")
    end
end
local entryStatus = ""
local returnsFunction = results[1] == true and type(results[2]) == "function"
if __arena_entry_call == true and returnsFunction then
    emit("-- Arena Env: synthetic entry call; the file's top-level returned a function, as an executor would call it with no arguments; not an observed event")
    local outcome = table.pack(pcall(results[2]))
    if not outcome[1] then
        local message = tostring(outcome[2]):gsub("[\r\n]+", " "):gsub("[%z\1-\8\11\12\14-\31]", "?")
        entryStatus = "error"
        emit("-- Arena Env: synthetic entry error: " .. message)
    else
        entryStatus = "completed"
        if outcome.n > 1 then
            emit("-- Arena Env: synthetic entry returned " .. arguments(table.unpack(outcome, 2, outcome.n)))
        end
    end
end
local lines, scenario = {}, {}
for i, event in ipairs(events) do
    local line = render(event)
    if i <= scenarioStart then lines[#lines + 1] = line else scenario[#scenario + 1] = line end
end
local encoded = {}
for _, callback in ipairs(callbacks) do
    local parts = {}
    for i = 1, #callback.fingerprint do parts[i] = string.format("%02x", string.byte(callback.fingerprint, i)) end
    encoded[#encoded + 1] = table.concat(parts)
end
local output = #lines == 0 and "" or ("-- Arena Env: Luau VM; Roblox values and proxy returns are simulated. Trace is partial.\n" .. table.concat(lines, "\n"))
local function jsonQuote(value)
    return '"' .. tostring(value):gsub('[%z\1-\31\\"]', function(c)
        local b = string.byte(c)
        if c == '"' then return '\\"' end
        if c == "\\" then return '\\\\' end
        if c == "\n" then return '\\n' end
        if c == "\r" then return '\\r' end
        if c == "\t" then return '\\t' end
        return string.format('\\u%04x', b)
    end) .. '"'
end
local function eventJson(event)
    local fields = {"\"sequence\":" .. tostring(event.sequence or 0), "\"type\":" .. jsonQuote(event.kind)}
    for _, key in ipairs({"name", "path", "args", "note", "text", "value", "values"}) do
        if event[key] ~= nil then fields[#fields + 1] = jsonQuote(key) .. ":" .. jsonQuote(event[key]) end
    end
    if event.shape ~= nil then fields[#fields + 1] = "\"shape\":" .. jsonQuote(event.shape) end
    fields[#fields + 1] = '"time":' .. number(event.time or 0)
    return "{" .. table.concat(fields, ",") .. "}"
end
local jsonEvents = {}
for _, event in ipairs(events) do jsonEvents[#jsonEvents + 1] = eventJson(event) end
-- The simulated executor name travels with the trace, so an artifact can never be
-- read as if it came from that client.
local executorField = "null"
if type(executorName) == "string" and executorName ~= "" then
    executorField = "{\"name\":" .. jsonQuote(executorName) .. ",\"simulated\":true}"
end
local traceJson = "{\"schemaVersion\":1,\"runtime\":\"luau-web\",\"profile\":" .. jsonQuote(profileName)
    .. ",\"executor\":" .. executorField
    .. ",\"scheduler\":" .. jsonQuote(schedulerMode) .. ",\"complete\":" .. ((truncated or snapshotLimited or callbackLimited or schedulerLimited or instanceLimited or missingFontMetrics or curveLimited or nameLoggerLimited or taskErrors > 0 or taskYielded or pendingTasks > 0 or runStatus ~= "completed") and "false" or "true")
    .. ",\"events\":[" .. table.concat(jsonEvents, ",") .. "]"
    .. ",\"counts\":{\"events\":" .. tostring(#events) .. ",\"callbacks\":" .. tostring(#callbacks)
    .. ",\"instances\":" .. tostring(trackedCount) .. ",\"loopGuardCalls\":" .. tostring(loopUsed) .. "}}"
local diagnostics = "{\"status\":" .. jsonQuote(runStatus) .. ",\"error\":" .. jsonQuote(runError)
    .. ",\"outputLimit\":" .. tostring(truncated) .. ",\"snapshotLimit\":" .. tostring(snapshotLimited)
    .. ",\"callbackLimit\":" .. tostring(callbackLimited) .. ",\"schedulerLimit\":" .. tostring(schedulerLimited)
    .. ",\"instanceLimit\":" .. tostring(instanceLimited) .. ",\"taskErrors\":" .. tostring(taskErrors)
    .. ",\"taskYielded\":" .. tostring(taskYielded) .. ",\"pendingTasks\":" .. tostring(pendingTasks)
    .. ",\"missingFontMetrics\":" .. tostring(missingFontMetrics) .. ",\"curveLimited\":" .. tostring(curveLimited)
    .. ",\"loopCut\":" .. tostring(loopCut) .. ",\"loopBudget\":" .. tostring(loopBudget)
    .. ",\"loopUsed\":" .. tostring(loopUsed) .. ",\"captures\":" .. tostring(capturedSources)
    .. ",\"nameLoggerEntries\":" .. tostring(nameLoggerEntries)
    .. ",\"nameLoggerLimited\":" .. tostring(nameLoggerLimited)
    .. ",\"dynamicSourceCaptures\":" .. tostring(capturedDynamicSources)
    .. ",\"remoteLoadAttempts\":" .. tostring(remoteLoadAttempts)
    .. ",\"truncatedDynamicSources\":" .. tostring(truncatedDynamicSources)
    .. ",\"cutoffReason\":" .. jsonQuote(cutoffReason)
    .. ",\"fabricated\":{\"services\":" .. tostring(fabricatedServices)
    .. ",\"classes\":" .. tostring(fabricatedClasses)
    .. ",\"members\":" .. tostring(fabricatedMembers) .. "}"
    .. ",\"returnsFunction\":" .. tostring(returnsFunction == true)
    .. ",\"entryStatus\":" .. jsonQuote(entryStatus) .. "}"
return output, observedCount, table.concat(encoded, ","), table.concat(scenario, "\n"), traceJson, diagnostics
