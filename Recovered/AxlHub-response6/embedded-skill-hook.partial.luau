-- Partial static analysis; not a reconstructed or verified program.
-- Source SHA-256: e97bcfe6357b887639e97e44c6aada118686a3ba052b7384ac500c140f857f22
-- Do not execute: this artifact is for reading and may require external code.
error("Partial analysis only; do not execute")

        local lp = game:GetService("Players").LocalPlayer
        local RunService = game:GetService("RunService")
        local genv = (getgenv and getgenv()) or _G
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
        old = hookmetamethod(game, "__namecall", newcclosure(function(self, ...)
            local method = getnamecallmethod()
            if method == "InvokeServer" and genv.AxlMoveGuard then
                local a1 = ...
                if typeof(a1) == "string" and #a1 == 1 then
                    pcall(function()
                        if not isSkillRemote(self) then return end
                        _G.AxlLastSkillAt = tick()
                    end)
                end
            end
            if scriptInput[method] and checkcaller and checkcaller() then
                _G.AxlPressAt = tick()
            end
            if method == "Destroy" and tostring(self) == "PlayerGui" then
                return
            end
            if method == "Emit" and self:IsA("ParticleEmitter") then
                if setnamecallmethod then setnamecallmethod(method) end
                return old(self, 1)
            end
            if method == "FireServer" or method == "InvokeServer" then
                local providers = _G.AxlAimProviders
                local firstArg = ...
                if providers and typeof(firstArg) == "Vector3" then
                    local magnitude = firstArg.Magnitude
                    local isDirection = magnitude > 0.5 and magnitude < 1.5
                    local ownCall = checkcaller and checkcaller()
                    if isDirection and ownCall then
                        return old(self, ...)
                    end
                    local fromScript = true
                    if checkcaller then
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
                        if setnamecallmethod then setnamecallmethod(method) end
                        return old(self, table.unpack(args, 1, args.n))
                    end
                end
            end
            if (method == "FireServer" or method == "InvokeServer") then
                local manual = not (checkcaller and checkcaller()) and (tick() - (_G.AxlPressAt or 0)) >= 1
                if manual then
                    local parent = self.Parent
                    local pc = parent and parent.ClassName
                    local ch = lp.Character
                    if pc == "Tool" or pc == "Humanoid" or (parent ~= nil and parent == ch) then
                        local packed = table.pack(...)
                        local changed, faceDir = fixSkillArgs(packed)
                        if changed and genv.AxlMoveGuard then _G.AxlLastSkillAt = tick() end
                        if faceDir then
                            local root = ch and ch.PrimaryPart
                            if root then lockFacing(root.Position + faceDir * 50) end
                        end
                        if changed then
                            if setnamecallmethod then setnamecallmethod(method) end
                            return old(self, table.unpack(packed, 1, packed.n))
                        end
                    end
                end
            end
            if setnamecallmethod then setnamecallmethod(method) end
            return old(self, ...)
        end))
