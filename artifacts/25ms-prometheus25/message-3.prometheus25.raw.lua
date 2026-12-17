do
  local v1 = true
  pcall(function() (getgenv())["25ms was here :)"] = function() end end)
  local gmatch, f1 = string.gmatch, function() error("I meow a lot!") end
  local random, v2 = math.random, table and table.unpack or unpack

  local v3, v4, v5, v6 = random(3, 65), 0, 0, {
    pcall(function()
      local v7 = 11265682 - "jfrBZ5H5nj" ^ 7451546
      return "O63PdHMjzNgaq" / v7
    end),
  }

  local v8 = v6[2]
  local v9 = tonumber((gmatch(tostring(v8), ":(%d*):"))())

  for i = 1, v3 do
    local v10, v11 = math.random(1, 100), random(0, 255)
    local v12, v13, gsub = random(1, v10), random(1, 2) == 1, v8:gsub(":(%d*):", ":" .. tostring(random(0, 10000)) .. ":")

    local v14 = {
      pcall(function()
        if random(1, 2) == 1 or i == v3 then
          local v15 = tonumber((gmatch(tostring(({
            pcall(function()
              local v16 = 6754131 - "d0" ^ 12750445
              return "2vvzf" / v16
            end),
          })[2]), ":(%d*):"))())

          v1 = v1 and v9 == v15
        end

        if v13 then
          error(gsub, 0)
        end

        local v17 = {}

        for j = 1, v10 do
          v17[j] = random(0, 255)
        end

        v17[v12] = v11
        return v2(v17)
      end),
    }

    if v13 then
      v1 = v1 and v14[1] == false and v14[2] == gsub
    else
      v1 = v1 and v14[1]
      v4 = (v4 + v14[v12 + 1]) % 256
      v5 = (v5 + v11) % 256
    end
  end

  local v18 = loadstring or load or (getfenv(print)).load or (getfenv(print)).loadstring

  if not v18 then
    local v19, v20 = pcall(function() return require("@lune/luau") end)
    v18 = v20 and v20.load
  end

  local v21 = true

  if v18 then
    local v22, v23 = tonumber((gmatch(tostring(({
      (v18("return pcall(function()return 1/\"abc\"end)"))(),
    })[2]), ":(%d*):"))()), tonumber((gmatch(tostring(({
      (v18("\nreturn pcall(function()return 1/\"abc\"end)"))(),
    })[2]), ":(%d*):"))())

    v21 = v22 ~= v23
  end

  v1 = v1 and v4 == v5 and v21
  local v24 = not v1 and f1()
end

do
  local floor, random2, remove, char, v25, v26, v27, v28 = math.floor, math.random, table.remove, string.char, 0, 2, {}, {}

  for k = 1, 256 do
    v28[k] = k
  end

  repeat
    local v29 = random2(1, #v28)
    local v30 = remove(v28, v29)
    v27[v30] = char(v30 - 1)
  until #v28 == 0

  local v31 = {}

  local function f2()
    if #v31 == 0 then
      v25 = (v25 * 61 + 25145968255943) % 35184372088832

      repeat
        v26 = v26 * 87 % 257
      until v26 ~= 1

      local v32 = v26 % 32
      local v33 = floor(v25 / 2 ^ (13 - (v26 - v32) / 32)) % 4294967296 / 2 ^ v32
      local v34 = floor(v33 % 1 * 4294967296) + floor(v33)
      local v35 = v34 % 65536
      local v36, v37 = (v34 - v35) / 65536, v35 % 256
      local v38, v39 = (v35 - v37) / 256, v36 % 256
      local v40 = (v36 - v39) / 256
      v31 = { v37, v38, v39, v40 }
    end

    return table.remove(v31)
  end

  local v41 = {}
  A = setmetatable({}, { __index = v41, __metatable = false })

  function V(p1, p2)
    local v42 = v41

    if v42[p2] then
    else
      v31 = {}
      local v43 = v27
      v25 = p2 % 35184372088832
      v26 = p2 % 255 + 2
      local v44 = string.len(p1)
      v42[p2] = ""
      local v45 = 175

      for m = 1, v44 do
        v45 = (string.byte(p1, m) + f2() + v45) % 256
        v42[p2] = v42[p2] .. v43[v45 + 1]
      end
    end

    return p2
  end
end

local v46 = false

local v47, v48, f3, v49, part, part2, v50, getChildren, v51, v52, v53, v54, v55, f4, v56, v57,
  v58, f5, v59, httpGet, v60, v61, index, v62, v63, v64, v65, v66, create, v67, v68, v69, v70,
  cframe, v71, v72, heartbeat, connect, coreGui, uiAspectRatioConstraint, uiCorner, textLabel,
  textButton, textLabel2, imageButton, mouseButton1Click, mouseButton1Click2,
  mouseButton1Click3, instance, new, uiCorner2, instance2, new2, uiCorner3, instance3, new3,
  uiCorner4, f6, f7, v73, v74, findFirstChildOfClass, name, name2, v75, v76, f8, v77, f9, v78,
  f10, v79, v80, v81, v82, v83, screenGui, frame, textBox, textButton2, v84

f8 = function()
  v46 = true
  return function() return f8() end
end

heh = f8

if v46 then
  return "dtc, discord.gg/25ms always better"
else
  v77 = {}
  v77[1] = v77

  pcall(function()
    task.spawn(v77)
    v46 = true
    return
  end)

  pcall(function()
    task.spawn({})
    v46 = true
    return
  end)

  if v46 then
    return "discord.gg/25ms detected this garbage"
  else
    debug[debug.getinfo and "getinfo" or "info"](function()
      v46 = true
      return
    end, "f")

    task.delay(0, function() return end)
    task.wait(0.1)
    task.delay(2, function() return end)

    f9 = function()
      v46 = true
      return
    end

    ff = f9
    v48 = game

    if (v48:FindFirstChild("NiggaService")) then
      v46 = true
    end

    f3 = function(p3)
      if p3 == 1 then
        if (pcall(function()
          for n = 1, 100 do
            Webhook = "https://discord.com/api/webhooks/16827157017477441261/9TfZ80rSAQg1b4iTH5JVV0fFosInSvlzAQ3ytHACIBl1Fi7brS7j7UJM52gcTLIxlgKB"
          end

          error("meow")
          return
        end)) then
          v46 = true
        end
      else
        if (pcall(function()
          for i6 = 1, 100 do
            Webhook = "https://discord.com/api/webhooks/55663759946855956641/0zCICskI3aUUwz11XOVruIUt9WrXGkmXZLAjLxxUWUIQXbw8RwIGBr3zyUG2KtwEASou"
          end

          return
        end)) then
        else
          v46 = true
        end
      end

      return
    end

    if (math.random(1, 2)) == 1 then
      f3(1)
      f3()
    else
      f3()
      f3(1)
    end

    v78 = nil

    v49 = pcall(function()
      v78 = true

      for i7 = 1, 200 do
        pcall(function()
          game[(string.char(math.random(1, 120)))]("https://discord.com/api/webhooks/8278143142498749706/RkRMmYyt1XInCe8I08qR9STe16jF6fhR4JXoqTiWKN9HIe51yxIiVwKhAqmhLF2iqj5F")
          return
        end)
      end

      return
    end)

    if not v78 then
      v46 = true
    end

    if not v49 then
      v46 = true
    end

    f10 = function(p4) return ("").sub((tostring(p4)), 1, 900000000) end
    part = Instance.new("Part")
    part2 = Instance.new("Part")

    if part.Name ~= part2.Name then
      return "dtc, discord.gg/25ms always better"
    else
      if (f10(part.Name == part2.Name)) ~= (f10((f10(part.Name)) == (f10(part2.Name)))) then
        return "dtc, discord.gg/25ms always better"
      else
        f4 = function(p5)
          local count = 0

          for key, value in pairs(p5) do
            count = count + 1
          end

          return tonumber(f10(count))
        end

        v50 = workspace
        getChildren = v50:GetChildren()
        v51 = tonumber(f10(#getChildren))
        v52 = tonumber(f10(#getChildren))
        v53 = f4(getChildren)
        v54 = v51 ~= v52
        v55 = v54 or v52 ~= v53

        if v55 then
          print(v51, v52, v53)
          return "dtc, discord.gg/25ms always better"
        else
          v56 = { "Part", "Model", "Camera", "Terrain" }
          v57 = 0

          for i8 = 1, #v56 do
            v74 = workspace
            findFirstChildOfClass = v74:FindFirstChildOfClass(v56[i8])

            if findFirstChildOfClass then
              v57 = v57 + 1

              if v57 > v51 then
                return "dtc, discord.gg/25ms always better"
              else
                if v51 == 1 then
                  name = getChildren[1].Name
                  name2 = findFirstChildOfClass.Name
                  v75 = (f10(name)) ~= (f10(name2))
                  v76 = v75 or name ~= name2

                  if v76 then
                    return "dtc, discord.gg/25ms always better"
                  else
                    ::L15819420::
                    ::L6748172::
                  end
                else
                  goto L15819420
                end
              end
            else
              goto L6748172
            end
          end

          v59 = loadstring
          v58 = game
          httpGet = v58.HttpGet
          v60 = httpGet(v58, "https://you.whimper.xyz/safety/v1.lua")
          v61 = v59(v60, "Congrats for getting this far discord.gg/25ms on top")
          f5 = function() end
          v79 = 0
          v80 = 0

          index = function(p6, p7)
            local v85 = p7
            v79 = v79 + 1

            if (type(v85)) == "string" then
              if not (pcall(("").sub, v85, 1, 20)) then
                v46 = true
              end

              v80 = v80 + (("").len(v85))
              return v81
            else
              v46 = true
            end
          end

          v81 = {}

          if (v61(setmetatable({ "bat is gay" }, {
            __index = index,
            __newindex = f5,
            __call = f5,
            __tostring = f5,
            __iter = f5,
            __len = f5,
            __metatable = false,
          }))) then
            return "dtc, discord.gg/25ms always better"
          else
            for i9 = 1, 100 do
              v73 = (("").sub(v81[i9], v79, v79)) == "\27"

              if i9 == v80 then
                if v73 then
                else
                  v46 = true
                end

                ::L692220::
              else
                if v73 then
                  v46 = true
                  return "dtc, discord.gg/25ms always better"
                else
                  goto L692220
                end
              end
            end

            if v81[420] ~= "\27" then
              v46 = true
              return "dtc, discord.gg/25ms always better"
            else
              v62 = v46
              v63 = v62 or v79 == 0

              if v63 then
                return "dtc, discord.gg/25ms always better"
              else
                v47 = true
                ::L15523058::

                if v46 then
                  return "dtc, discord.gg/25ms always better"
                else
                  v64 = (math.random()) == (math.random())

                  v65 = v64
                  v65 = v64 or (tostring(math.random())) == (tostring(math.random()))

                  if v65 then
                    v46 = true
                    return "dtc, discord.gg/25ms always better"
                  else
                    v82 = nil
                    v82 = function() return v82 end

                    v66 = spawn

                    create = v66 or coroutine.create
                    create(v82)

                    if not v47 then
                      v67 = game
                      v68 = v67

                      if not v67 then
                        v69 = workspace
                        v70 = v69

                        if not v69 then
                          cframe = CFrame
                          v71 = cframe or task
                          v70 = v71
                        end

                        v68 = v70
                      end

                      if v68 then
                        return "discord.gg/25ms detected this garbage aswell 😭"
                      else
                        ::L11034398::
                        v83 = 0
                        v72 = game
                        heartbeat = (v72:GetService("RunService")).Heartbeat

                        connect = heartbeat:Connect(function()
                          v83 = v83 + 1
                          return
                        end)

                        repeat
                          task.wait()
                        until v83 >= 2

                        connect:Disconnect()
                        coreGui = game.CoreGui

                        for key2, value2 in pairs(coreGui:GetChildren()) do
                          if value2.Name == "56rKeySystemUi" then
                            value2:Destroy()
                          end
                        end

                        screenGui = (Instance.new("ScreenGui"))
                        frame = (Instance.new("Frame"))
                        uiAspectRatioConstraint = Instance.new("UIAspectRatioConstraint")
                        uiCorner = Instance.new("UICorner")
                        textLabel = Instance.new("TextLabel")
                        textBox = (Instance.new("TextBox"))
                        instance = Instance
                        new = instance.new
                        uiCorner2 = new("UICorner")
                        textButton = Instance.new("TextButton")
                        instance2 = Instance
                        new2 = instance2.new
                        uiCorner3 = new2("UICorner")
                        textButton2 = (Instance.new("TextButton"))
                        instance3 = Instance
                        new3 = instance3.new
                        uiCorner4 = new3("UICorner")
                        textLabel2 = Instance.new("TextLabel")
                        imageButton = Instance.new("ImageButton")

                        screenGui.Name = "56rKeySystemUi"
                        screenGui.Parent = game.CoreGui
                        screenGui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling

                        frame.Parent = screenGui
                        frame.BackgroundColor3 = Color3.fromRGB(5, 5, 5)
                        frame.BorderSizePixel = 0
                        frame.Active = true
                        frame.Draggable = true
                        frame.AnchorPoint = Vector2.new(0.5, 0.5)
                        frame.Position = UDim2.new(0.5, 0, 0.5, 0)
                        frame.Size = UDim2.new(0.25, 0, 0.25, 0)

                        uiAspectRatioConstraint.Parent = frame
                        uiAspectRatioConstraint.AspectRatio = 1.5196078431373

                        uiCorner.CornerRadius = UDim.new(0.1, 0)
                        uiCorner.Parent = frame

                        textLabel.Parent = frame
                        textLabel.BackgroundTransparency = 1
                        textLabel.Position = UDim2.new(0.32, 0, 0.12, 0)
                        textLabel.Size = UDim2.new(0.37, 0, 0.2, 0)
                        textLabel.Font = Enum.Font.Oswald
                        textLabel.Text = "UAE HUB"
                        textLabel.TextColor3 = Color3.fromRGB(255, 255, 255)
                        textLabel.TextScaled = true

                        textBox.Parent = frame
                        textBox.BackgroundColor3 = Color3.fromRGB(50, 50, 50)
                        textBox.BorderSizePixel = 0
                        textBox.Position = UDim2.new(0.27, 0, 0.42, 0)
                        textBox.Size = UDim2.new(0.46, 0, 0.16, 0)
                        textBox.Font = Enum.Font.SourceSans
                        textBox.Text = "Enter Your Key here"
                        textBox.TextColor3 = Color3.fromRGB(255, 255, 255)
                        textBox.TextScaled = true

                        uiCorner2.Parent = textBox

                        textButton.Parent = frame
                        textButton.BackgroundColor3 = Color3.fromRGB(33, 141, 0)
                        textButton.BorderSizePixel = 0
                        textButton.Position = UDim2.new(0.17, 0, 0.7, 0)
                        textButton.Size = UDim2.new(0.27, 0, 0.13, 0)
                        textButton.Font = Enum.Font.SourceSansBold
                        textButton.Text = "Check Key"
                        textButton.TextColor3 = Color3.fromRGB(255, 255, 255)
                        textButton.TextScaled = true

                        uiCorner3.Parent = textButton

                        textButton2.Parent = frame
                        textButton2.BackgroundColor3 = Color3.fromRGB(0, 3, 165)
                        textButton2.BorderColor3 = Color3.fromRGB(255, 255, 255)
                        textButton2.Position = UDim2.new(0.56, 0, 0.7, 0)
                        textButton2.Size = UDim2.new(0.27, 0, 0.13, 0)
                        textButton2.Font = Enum.Font.SourceSansBold
                        textButton2.Text = "Get Key (Free in discord)"
                        textButton2.TextColor3 = Color3.fromRGB(255, 255, 255)
                        textButton2.TextScaled = true

                        uiCorner4.Parent = textButton2

                        textLabel2.Parent = frame
                        textLabel2.BackgroundTransparency = 1
                        textLabel2.Position = UDim2.new(0.07, 0, 0.88, 0)
                        textLabel2.Size = UDim2.new(0.28, 0, 0.11, 0)
                        textLabel2.Font = Enum.Font.GothamBold
                        textLabel2.Text = "Team - UAE HUB"
                        textLabel2.TextColor3 = Color3.fromRGB(255, 255, 255)
                        textLabel2.TextScaled = true

                        imageButton.Parent = frame
                        imageButton.BackgroundTransparency = 1
                        imageButton.Position = UDim2.new(0.88, 0, 0.05, 0)
                        imageButton.Size = UDim2.new(0.08, 0, 0.12, 0)

                        f6 = function()
                          local v86 = frame
                          local v87

                          v86:TweenSize(
                            (UDim2.new(0, 0, 0, 0)), Enum.EasingDirection.Out,
                            Enum.EasingStyle.Quad, 0.5, true
                          )

                          wait(1)

                          v87 = screenGui
                          v87:Destroy()

                          return
                        end

                        imageButton.Image = "rbxassetid://1249929622"

                        mouseButton1Click = imageButton.MouseButton1Click
                        mouseButton1Click:Connect(f6)

                        mouseButton1Click2 = textButton2.MouseButton1Click

                        mouseButton1Click2:Connect(function()
                          setclipboard("https://discord.gg/AFGfDeZ6Jf")
                          textButton2.Text = "Copied List!"
                          return
                        end)

                        f7 = function()
                          local v88, v89, v90

                          if textBox.Text == v84 then
                            textBox.Text = "Verified Successfully!"
                            wait(1)

                            v88 = frame

                            v88:TweenSize(
                              (UDim2.new(0, 0, 0, 0)), Enum.EasingDirection.Out,
                              Enum.EasingStyle.Quad, 0.5, true
                            )

                            v89 = screenGui
                            v89:Destroy()

                            wait(1)
                            print("Verified Successfully")
                            v90 = game
                            ;(loadstring(v90:HttpGet("https://github.com/h8r-uae/UAE/raw/refs/heads/main/blade%20ball")))()
                          else
                            textBox.Text = "Invalid Key!"
                            wait(1.5)
                            textBox.Text = "Enter Your Key here"
                          end

                          return
                        end

                        v84 = "UAEHUBV1"

                        mouseButton1Click3 = textButton.MouseButton1Click
                        mouseButton1Click3:Connect(f7)

                        return
                      end
                    else
                      goto L11034398
                    end
                  end
                end
              end
            end
          end
        end
      end
    end
  end
end
