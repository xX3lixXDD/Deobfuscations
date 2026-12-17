local function f1(p1)
  local v1 = 1
  local v2 = 0

  for i = 1, p1 do
    local v3 = v1
    v1 = v2 + v1
    v2 = v3
    print("fib step", i, v2)
  end

  return v2
end

local function f2(p2)
  return p2:gsub("%s+", "-"):lower()
end

local v4 = {}

for index, value in ipairs({ "zigzag deobfuscation", "25ms engine", "prometheus fork" }) do
  local v5 = f2(value)

  if #v5 > 12 then
    v4[#v4 + 1] = string.upper(v5)
  else
    v4[#v4 + 1] = "[" .. v5 .. "]"
  end
end

local v6 = {}

for index2, value2 in ipairs(v4) do
  local v7 = #value2
  local count = 0

  for j = 1, v7 do
    if value2:sub(j, j) == "-" then
      count = count + 1
    end
  end

  v6[#v6 + 1] = count
end

local total = 0

repeat
  total = total + 3
until total >= 15

print("fib(10) =", f1(10))
print("tags:", table.concat(v4, " | "))
print("dashes:", table.concat(v6, ","))
print("total =", total)
