local function f2(p1)
  local v19 = 0
  local v20 = 1

  for k = 1, p1 do
    local v21 = v19 + v20
    v19 = v20
    v20 = v21
    print("fib step", k, v19)
  end

  return v19
end

local function f3(p2)
  return p2:gsub("%s+", "-"):lower()
end

local v22 = {}

for index, value in ipairs({ "zigzag deobfuscation", "25ms engine", "prometheus fork" }) do
  local v23 = f3(value)

  if #v23 > 12 then
    v22[#v22 + 1] = string.upper(v23)
  else
    v22[#v22 + 1] = "[" .. v23 .. "]"
  end
end

local v24 = {}

for index2, value2 in ipairs(v22) do
  local v25 = #value2
  local count = 0

  for m = 1, v25 do
    if value2:sub(m, m) == "-" then
      count = count + 1
    end
  end

  v24[#v24 + 1] = count
end

local total = 0

repeat
  total = total + 3
until total >= 15

print("fib(10) =", f2(10))
print("tags:", table.concat(v22, " | "))
print("dashes:", table.concat(v24, ","))
print("total =", total)
