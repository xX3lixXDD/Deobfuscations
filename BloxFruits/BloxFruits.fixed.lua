--[[
    ================================================================
     Blox Fruits - Fixed Loader  (نسخة مُصحّحة جاهزة للتشغيل)
    ================================================================

     المشكلة: ملف BloxFruits.restored.lua ناتج فك تشفير غير مكتمل
     (VM ناقص) فيؤدي أخطاء كثيرة في الكونسول ولا يعمل.

     الحل: هذه النسخة المحمّل (Loader) الصحيح:
       1) تتحقق أنك داخل منفّذ Roblox صحيح.
       2) تضبط الفريق (Team) من متغير واحد في الأعلى.
       3) تحمّل سكربت Blox Fruits الرسمي من مستودع ru-3/PhantomOnyx
          (نفس واجهة QuantumOnyx الرسمية) وتشغّله بأمان مع pcall
          وإعادة محاولة تلقائية.

     الاستخدام: نفّذ هذا الملف فقط داخل المنفّذ وأنت داخل لعبة
     Blox Fruits، وستظهر واجهة QuantumOnyx الرسمية.

     المصدر الرسمي: https://github.com/ru-3/PhantomOnyx
    ================================================================
]]

-- ⚙️ الإعدادات: غيّر الفريق هنا ("Pirates" أو "Marines")
local TEAM = "Pirates"

-- روابط النسخة الرسمية (فرع main)
local SCRIPT_URL = "https://raw.githubusercontent.com/ru-3/PhantomOnyx/refs/heads/main/games/k8x2m9q4a7z1b6r3t5w0n2c8.lua"

-- U0001f6e1️ فحص بيئة المنفّذ
if not game or not game.GetService then
	error("[BloxFruits Fixed] هذا السكربت يعمل داخل منفّذ Roblox فقط.")
end

local Players = game:GetService("Players")
local LocalPlayer = Players.LocalPlayer
if not LocalPlayer then
	error("[BloxFruits Fixed] LocalPlayer غير موجود، تأكد أنك داخل اللعبة ثم أعد التنفيذ.")
end

-- U0001f3f4 ضبط الفريق قبل التحميل (بعض نسخ QuantumOnyx تقرأه من getgenv)
local genv = (typeof(getgenv) == "function" and getgenv()) or _G
genv.Team = TEAM

-- U0001f4e5 التحميل مع إعادة محاولة (حتى 3 مرات)
local source = nil
for attempt = 1, 3 do
	local got = nil
	local okGet = pcall(function()
		got = game:HttpGet(SCRIPT_URL, true)
	end)
	if okGet and type(got) == "string" and #got > 1000 then
		source = got
		break
	end
	warn(("[BloxFruits Fixed] فشل التحميل، المحاولة %d/3 ..."):format(attempt))
	task.wait(1.5)
end

if not source then
	error("[BloxFruits Fixed] تعذّر تحميل السكربت الرسمي. تحقق من اتصال الإنترنت أو أن المنفّذ يدعم game:HttpGet.")
end

-- ▶️ التشغيل
local chunk, compileErr = loadstring(source)
if not chunk then
	error("[BloxFruits Fixed] خطأ ترجمة في السكربت المُحمّل: " .. tostring(compileErr))
end

local ran, runErr = pcall(chunk)
if not ran then
	warn("[BloxFruits Fixed] خطأ تشغيل: " .. tostring(runErr))
end
