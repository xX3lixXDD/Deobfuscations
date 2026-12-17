-- Partial static analysis; not a reconstructed or verified program.
-- Source SHA-256: e97bcfe6357b887639e97e44c6aada118686a3ba052b7384ac500c140f857f22
-- Do not execute: this artifact is for reading and may require external code.
error("Partial analysis only; do not execute")

        local Players = game:GetService("Players")
        local localPlayer = Players.LocalPlayer
        local ReplicatedStorage = game:GetService("ReplicatedStorage")
do
    local modules = ReplicatedStorage:WaitForChild("Modules")
    local UserInputService = game:GetService("UserInputService")
    local FastGun = {
        fn = nil,
        assist = nil,
        looked = 0,
        heat = {},
        last = {},
        data = {},
        ShootsPerTarget = { ["Dual Flintlock"] = 2 },
        SpecialShoots = {
            ["Skull Guitar"] = "Custom",
            Bazooka = "Position",
            Cannon = "Position",
            Dragonstorm = "Overheat",
        },
        input = {
            UserInputType = (UserInputService.TouchEnabled and not UserInputService.MouseEnabled)
                and Enum.UserInputType.Touch or Enum.UserInputType.MouseButton1,
            Position = Vector3.zero,
        },
    }
    local function combatUtil()
        return require(modules.CombatUtil)
    end
    local function findViaAttack()
        local ok, fn = pcall(function()
            local cc = require(ReplicatedStorage.Controllers.CombatController)
            local found
            if getupvalues then
                local ups = getupvalues(cc.Attack)
                found = type(ups) == "table" and ups[9] or nil
            end
            if type(found) ~= "function" and getupvalue then
                found = getupvalue(cc.Attack, 9)
            end
            return found
        end)
        if not ok or type(fn) ~= "function" then return nil end
        local checked = false
        if debug.getconstants then
            local okc, consts = pcall(debug.getconstants, fn)
            if okc and type(consts) == "table" then
                checked = true
                if not table.find(consts, "LocalShotsLeft") then
                    local okn, name = pcall(debug.info, fn, "n")
                    local okp, nparams = pcall(debug.info, fn, "a")
                    if not (okn and name == "shootGun" and okp and nparams == 2) then return nil end
                end
            end
        end
        if not checked and debug.info then
            local okn, name = pcall(debug.info, fn, "n")
            if okn and type(name) == "string" and name ~= "" and name ~= "shootGun" then return nil end
        end
        return fn
    end
    local function resolveShootGun()
        if FastGun.fn then return FastGun.fn end
        local gap = (FastGun.fails or 0) >= 3 and 30 or 3
        if tick() - FastGun.looked < gap then return nil end
        FastGun.looked = tick()
        FastGun.fn = findViaAttack()
        if not FastGun.fn and (FastGun.fails or 0) < 3 then pcall(function()
            for _, f in ipairs(getgc(false)) do
                if type(f) == "function" and f ~= getgenv().AxlGunShoot and islclosure(f) then
                    local info = debug.getinfo(f)
                    if info and info.numparams == 2 then
                        local ok, consts = pcall(debug.getconstants, f)
                        if ok and type(consts) == "table" and table.find(consts, "LocalShotsLeft") and table.find(consts, "LocalTotalShots") then
                            FastGun.fn = f
                            break
                        end
                    end
                end
            end
        end) end
        if FastGun.fn then
            pcall(function()
                for _, up in ipairs(getupvalues(FastGun.fn)) do
                    if type(up) == "table" and type(rawget(up, "getTargetInfo")) == "function" then
                        FastGun.assist = up
                        break
                    end
                end
            end)
        else
            FastGun.fails = (FastGun.fails or 0) + 1
        end
        return FastGun.fn
    end
    local function gunData(name)
        local cached = FastGun.data[name]
        if cached then return cached end
        local ok, result = pcall(function()
            return combatUtil():GetWeaponData(name)
        end)
        cached = (ok and type(result) == "table") and result or {}
        FastGun.data[name] = cached
        return cached
    end
    local function aimPartOf(target)
        if typeof(target) == "Vector3" then
            return { CFrame = CFrame.new(target), Position = target }
        end
        if typeof(target) == "CFrame" then
            return { CFrame = target, Position = target.Position }
        end
        if typeof(target) ~= "Instance" then return nil end
        if target:IsA("BasePart") then return target end
        local part = target:FindFirstChild("HumanoidRootPart") or target:FindFirstChild("Hitbox") or target.PrimaryPart
        if part then return part end
        local ok, pivot = pcall(function() return target:GetPivot() end)
        return ok and { CFrame = pivot, Position = pivot.Position } or nil
    end
    local function gunReady(tool, data)
        local now = tick()
        local cooldown = tonumber(data.Cooldown) or 0.2
        if data.ShootStyle == "Gatling" then
            local limit = (tonumber(data.OverheatLimit) or 3) - 0.1
            local state = FastGun.heat[tool.Name]
            if not state then
                state = { heat = 0, cooling = false, prev = now }
                FastGun.heat[tool.Name] = state
            end
            local dt = now - state.prev
            state.prev = now
            if state.cooling or dt > 0.4 then
                state.heat = math.max(state.heat - dt, 0)
                if state.heat <= 0 then state.cooling = false end
            else
                state.heat = state.heat + dt
                if state.heat >= limit then state.cooling = true end
            end
            if state.cooling then return false end
        else
            if not tool.Enabled or (tonumber(tool:GetAttribute("LocalShotsLeft")) or 1) < 1 then
                return false
            end
            if combatUtil():IsGunReloading(tool) then return false end
        end
        return now - (FastGun.last[tool.Name] or 0) >= cooldown
    end
    local gunAim, gunAimToken = nil, 0
    if _G.AxlAimProviders then
        table.insert(_G.AxlAimProviders, function()
            return gunAim
        end)
    end
    local mouseModule, mouseTried = nil, false
    local function getMouseModule()
        if not mouseTried then
            mouseTried = true
            local m = ReplicatedStorage:FindFirstChild("Mouse")
            if m and m:IsA("ModuleScript") then
                local ok, res = pcall(require, m)
                if ok and type(res) == "table" then mouseModule = res end
            end
        end
        return mouseModule
    end
    local function shootGunAt(target)
        local character = localPlayer.Character
        local tool = character and character:FindFirstChildOfClass("Tool")
        if not tool or tool.ToolTip ~= "Gun" then return false end
        local shootFn = resolveShootGun()
        local part = aimPartOf(target)
        if not shootFn or not part then return false end
        local data = gunData(tool.Name)
        local okReady, ready = pcall(gunReady, tool, data)
        if okReady and not ready then return false end
        local now = tick()
        local cooldown = tonumber(data.Cooldown) or 0.2
        local shots = FastGun.ShootsPerTarget[tool.Name] or 1
        if data.ShootStyle == "Gatling" then
            shots = math.clamp(math.floor((now - (FastGun.last[tool.Name] or 0)) / cooldown), 1, 3)
        end
        FastGun.last[tool.Name] = now
        local assist = FastGun.assist
        local original = assist and assist.getTargetInfo
        if assist then
            pcall(function() assist.getTargetInfo = function() return { Part = part } end end)
        end
        local aimPos = part.Position
        pcall(function()
            local cam = workspace.CurrentCamera
            local v = cam:WorldToViewportPoint(aimPos)
            if v.Z <= 0 or v.X < 0 or v.Y < 0 or v.X > cam.ViewportSize.X or v.Y > cam.ViewportSize.Y then
                cam.CFrame = CFrame.lookAt(cam.CFrame.Position, aimPos)
                v = cam:WorldToViewportPoint(aimPos)
            end
            local inset = game:GetService("GuiService"):GetGuiInset()
            FastGun.input.Position = Vector3.new(v.X - inset.X, v.Y - inset.Y, 0)
        end)
        gunAimToken = gunAimToken + 1
        local myAimToken = gunAimToken
        gunAim = aimPos
        _G.AxlPressAt = tick()
        local mouseMod = getMouseModule()
        local hadHit, oldHit = false, nil
        if mouseMod then
            pcall(function()
                oldHit = rawget(mouseMod, "Hit")
                hadHit = oldHit ~= nil
                mouseMod.Hit = CFrame.new(aimPos)
            end)
        end
        local fired = 0
        for _ = 1, shots do
            local ok, err = pcall(shootFn, tool, FastGun.input)
            if ok then
                fired = fired + 1
                FastGun.errs = 0
            else
                FastGun.errs = (FastGun.errs or 0) + 1
                FastGun.errAt = tick()
            end
        end
        if mouseMod then
            pcall(function()
                if hadHit then
                    mouseMod.Hit = oldHit
                else
                    mouseMod.Hit = nil
                end
            end)
        end
        if assist then pcall(function() assist.getTargetInfo = original end) end
        task.delay(0.25, function()
            if gunAimToken == myAimToken then gunAim = nil end
        end)
        return fired > 0
    end
        getgenv().AxlFastGunShoot = function(tool, target)
            if not tool or tool.ToolTip ~= "Gun" or not target then return false, false end
            if (FastGun.errs or 0) >= 3 and tick() - (FastGun.errAt or 0) < 15 then return false, false end
            if not resolveShootGun() then return false, false end
            local aim = target
            if FastGun.SpecialShoots[tool.Name] == "Position" then
                local part = aimPartOf(target)
                aim = part and part.Position
                if not aim then return false, true end
            end
            return shootGunAt(aim), true
        end
end
