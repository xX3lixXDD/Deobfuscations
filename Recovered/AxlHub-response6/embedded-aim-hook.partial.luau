-- Partial static analysis; not a reconstructed or verified program.
-- Source SHA-256: e97bcfe6357b887639e97e44c6aada118686a3ba052b7384ac500c140f857f22
-- Do not execute: this artifact is for reading and may require external code.
error("Partial analysis only; do not execute")

        local lp = game:GetService("Players").LocalPlayer
        local RunService = game:GetService("RunService")
        local genv = (getgenv and getgenv()) or _G
        local function pick(...)
            for i = 1, select("#", ...) do
                local f = select(i, ...)
                if type(f) == "function" then return f end
            end
        end
        local _newcclosure = pick(newcclosure, genv.newcclosure) or function(f) return f end
        local _getnc = pick(getnamecallmethod, get_namecall_method, genv.getnamecallmethod)
        local _setnc = pick(setnamecallmethod, set_namecall_method, genv.setnamecallmethod) or function() end
        local _checkcaller = pick(checkcaller, genv.checkcaller)
        local _getid = pick(getthreadidentity, getidentity, getthreadcontext, get_thread_identity, genv.getthreadidentity)
        local function isOwnCall()
            if _checkcaller then
                local ok, r = pcall(_checkcaller)
                if ok then return r == true end
            end
            if _getid then
                local ok, id = pcall(_getid)
                if ok and type(id) == "number" then return id > 2 end
            end
            return false
        end
        local HAS_CALLER_INFO = (_checkcaller ~= nil) or (_getid ~= nil)
        local function installNamecallHook(fn)
            local hm = pick(hookmetamethod, genv.hookmetamethod)
            if hm then
                local ok, old = pcall(hm, game, "__namecall", fn)
                if ok and old then return old end
            end
            local grm = pick(getrawmetatable, genv.getrawmetatable)
            if not grm then return nil end
            local mt = grm(game)
            local orig = rawget(mt, "__namecall")
            if type(orig) ~= "function" then return nil end
            local hf = pick(hookfunction, replaceclosure, genv.hookfunction)
            if hf then
                local ok, old = pcall(hf, orig, fn)
                if ok and old then return old end
            end
            local ro = pick(setreadonly, genv.setreadonly)
            local mw = pick(make_writeable, genv.make_writeable)
            if ro then pcall(ro, mt, false) elseif mw then pcall(mw, mt) end
            local okSet = pcall(function() mt.__namecall = fn end)
            if okSet and rawget(mt, "__namecall") == fn then
                if ro then pcall(ro, mt, true) end
                return orig
            end
            return nil
        end
        local function installIndexHook(fn)
            local hm = pick(hookmetamethod, genv.hookmetamethod)
            if hm then
                local ok, old = pcall(hm, game, "__index", fn)
                if ok and old then return old end
            end
            local grm = pick(getrawmetatable, genv.getrawmetatable)
            if not grm then return nil end
            local orig = rawget(grm(game), "__index")
            if type(orig) ~= "function" then return nil end
            local hf = pick(hookfunction, replaceclosure, genv.hookfunction)
            if hf then
                local ok, old = pcall(hf, orig, fn)
                if ok and old then return old end
            end
            return nil
        end
        local scriptInput = {
            SendKeyEvent = true,
            SendMouseButtonEvent = true,
            Button1Down = true,
            Button1Up = true,
            ClickButton1 = true,
            Activate = true,
        }
        local FACE_TIME = 0.6
        local function lockFacing(aim)
            local char = lp.Character
            local hrp = char and char.PrimaryPart
            if not hrp then return nil end
            local pos = hrp.Position
            local flat = Vector3.new(aim.X - pos.X, 0, aim.Z - pos.Z)
            if flat.Magnitude < 0.5 then return hrp end
            local dir = flat.Unit
            hrp.CFrame = CFrame.new(pos, pos + dir)
            _G.AxlFaceDir = dir
            _G.AxlFaceUntil = tick() + FACE_TIME
            return hrp
        end
        pcall(function() RunService:UnbindFromRenderStep("AxlFaceAim") end)
        RunService:BindToRenderStep("AxlFaceAim", Enum.RenderPriority.Last.Value, function()
            local untilAt = _G.AxlFaceUntil
            local dir = _G.AxlFaceDir
            if not untilAt or not dir or tick() > untilAt then return end
            local char = lp.Character
            local hrp = char and char.PrimaryPart
            if not hrp then return end
            local lv = hrp.CFrame.LookVector
            if lv.X * dir.X + lv.Y * dir.Y + lv.Z * dir.Z < 0.9995 then
                local pos = hrp.Position
                hrp.CFrame = CFrame.new(pos, pos + dir)
                hrp.AssemblyAngularVelocity = Vector3.zero
            end
        end)
        local function isSkillRemote(self)
            local ok, r = pcall(function()
                local parent = self.Parent
                if not parent then return false end
                local pc = parent.ClassName
                local ch = lp.Character
                return pc == "Tool" or pc == "Humanoid" or (ch ~= nil and parent == ch)
            end)
            return ok and r or false
        end
        local function dot2(a, b)
            return a.X * b.X + a.Z * b.Z
        end
        local function flatDir(v)
            local f = Vector3.new(v.X, 0, v.Z)
            if f.Magnitude < 0.05 then return nil end
            return f.Unit
        end
        local function fixSkillArgs(packed)
            local char = lp.Character
            local root = char and char.PrimaryPart
            local cam = workspace.CurrentCamera
            if not root or not cam then return false, nil end
            local cp = cam.CFrame.Position
            local rp = root.Position
            local cl = cam.CFrame.LookVector
            local fw = flatDir(cl)
            if not fw then return false, nil end
            local aimPt = _G.AxlAimPoint or (rp + fw * 60)
            local toCam = flatDir(cp - rp)
            local changed, faceDir = false, nil
            for i = 1, packed.n do
                local a = packed[i]
                local ta = typeof(a)
                if ta == "Vector3" then
                    if a.Magnitude >= 1.5 then
                        if (a - cp).Magnitude < 8 then
                            packed[i] = aimPt
                            changed = true
                            a = aimPt
                        end
                        faceDir = faceDir or flatDir(a - rp)
                    else
                        local fd = flatDir(a)
                        if fd and toCam and dot2(fd, toCam) > 0.99 then
                            local nd = aimPt - rp
                            if nd.Magnitude > 0.1 then
                                packed[i] = nd.Unit
                                changed = true
                                fd = flatDir(nd)
                            end
                        end
                        faceDir = faceDir or fd
                    end
                elseif ta == "CFrame" then
                    local p = a.Position
                    if (p - rp).Magnitude > 6 then
                        if (p - cp).Magnitude < 8 then
                            packed[i] = CFrame.new(aimPt) * (a - p)
                            changed = true
                            p = aimPt
                        end
                        faceDir = faceDir or flatDir(p - rp)
                    else
                        local fd = flatDir(a.LookVector)
                        if fd and toCam and dot2(fd, toCam) > 0.99 then
                            if (aimPt - p).Magnitude > 0.1 then
                                packed[i] = CFrame.lookAt(p, aimPt)
                                changed = true
                                fd = flatDir(aimPt - p)
                            end
                        end
                        faceDir = faceDir or fd
                    end
                end
            end
            return changed, faceDir
        end
        local old
        local hookFn = _newcclosure(function(self, ...)
            local method = _getnc and _getnc() or ""
            if method == "InvokeServer" then
                local a1 = ...
                if typeof(a1) == "string" and #a1 == 1 and isSkillRemote(self) then
                    _G.AxlLastSkillAt = tick()
                end
            end
            if scriptInput[method] and isOwnCall() then
                _G.AxlPressAt = tick()
            end
            if method == "Destroy" and tostring(self) == "PlayerGui" then
                return
            end
            if method == "Emit" and self.ClassName == "ParticleEmitter" then
                _setnc(method)
                return old(self, 1)
            end
            if method == "FireServer" or method == "InvokeServer" then
                local providers = _G.AxlAimProviders
                local firstArg = ...
                if providers and typeof(firstArg) == "Vector3" then
                    local magnitude = firstArg.Magnitude
                    local isDirection = magnitude > 0.5 and magnitude < 1.5
                    local ownCall = isOwnCall()
                    if isDirection and ownCall then
                        _setnc(method)
                        return old(self, ...)
                    end
                    local fromScript = true
                    if HAS_CALLER_INFO then
                        fromScript = ownCall or (tick() - (_G.AxlPressAt or 0)) < 1
                    end
                    local always = _G.AxlAimAlways
                    local aim = nil
                    for index = 1, #providers do
                        local provider = providers[index]
                        if fromScript or (always and always[provider]) then
                            aim = provider()
                            if aim then
                                break
                            end
                        end
                    end
                    if aim then
                        local args = table.pack(...)
                        local hrp = lockFacing(aim)
                        if isDirection then
                            if hrp then
                                local delta = aim - hrp.Position
                                if delta.Magnitude > 0.1 then
                                    args[1] = delta.Unit
                                end
                            end
                        else
                            args[1] = aim
                        end
                        _setnc(method)
                        return old(self, table.unpack(args, 1, args.n))
                    end
                end
            end
            if (method == "FireServer" or method == "InvokeServer") then
                local manual = not isOwnCall() and (tick() - (_G.AxlPressAt or 0)) >= 1
                if manual then
                    local parent = self.Parent
                    local pc = parent and parent.ClassName
                    local ch = lp.Character
                    if pc == "Tool" or pc == "Humanoid" or (parent ~= nil and parent == ch) then
                        local packed = table.pack(...)
                        local changed, faceDir = fixSkillArgs(packed)
                        if changed then _G.AxlLastSkillAt = tick() end
                        if faceDir then
                            local root = ch and ch.PrimaryPart
                            if root then lockFacing(root.Position + faceDir * 50) end
                        end
                        if changed then
                            _setnc(method)
                            return old(self, table.unpack(packed, 1, packed.n))
                        end
                    end
                end
            end
            _setnc(method)
            return old(self, ...)
        end)
        old = installNamecallHook(hookFn)
        if not old then
            error("nenhum metodo de hook __namecall disponivel neste executor")
        end
        do
            local okM, MOUSE = pcall(function() return lp:GetMouse() end)
            local function aimNow()
                local provs, always = _G.AxlAimProviders, _G.AxlAimAlways
                if provs and always then
                    for i = 1, #provs do
                        local p = provs[i]
                        if always[p] then
                            local ok, a = pcall(p)
                            if ok and typeof(a) == "Vector3" then return a end
                        end
                    end
                end
                return _G.AxlAimPoint
            end
            local oldIdx
            local idxFn = _newcclosure(function(self, k)
                if k ~= "Hit" or not MOUSE or not rawequal(self, MOUSE) then
                    return oldIdx(self, k)
                end
                local v = oldIdx(self, k)
                if typeof(v) ~= "CFrame" then return v end
                if isOwnCall() then return v end
                local ch = lp.Character
                local root = ch and ch.PrimaryPart
                local cam = workspace.CurrentCamera
                if not root or not cam then return v end
                if (v.Position - cam.CFrame.Position).Magnitude > 8 then return v end
                if not ch:FindFirstChildOfClass("Tool") then return v end
                local isF = genv.AxlIsFarming
                if genv.OnFarm and type(isF) == "function" and isF() then return v end
                local aim = aimNow()
                if typeof(aim) ~= "Vector3" then return v end
                local look = cam.CFrame.LookVector
                local flat = Vector3.new(look.X, 0, look.Z)
                if flat.Magnitude < 0.05 then return v end
                return CFrame.new(aim, aim + flat.Unit)
            end)
            oldIdx = installIndexHook(idxFn)
        end
