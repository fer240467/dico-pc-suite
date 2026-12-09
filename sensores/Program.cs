// Lector de sensores para Dico PC Suite Pro: temperaturas, ventiladores, frecuencias, cargas y voltajes.
// Desde la versión 2 también puede mover ventiladores, SOLO cuando Dico se lo pide por la entrada estándar:
//   set <id> <porcentaje>   pone ese control en modo manual con ese porcentaje
//   auto <id> | auto all    le devuelve el control a la placa madre / placa de video
//   ping                    "sigo vivo" (si Dico deja de hablar 8 s, todo vuelve a automático)
// Al cerrarse (Dico cerrado, entrada cerrada, error) todos los ventiladores vuelven a automático.
// Uso: sensores.exe           -> imprime una lectura en JSON y termina
//      sensores.exe --loop N  -> una línea JSON cada N ms hasta que se cierre la entrada estándar
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using LibreHardwareMonitor.Hardware;
using Microsoft.Win32;

internal static class Program
{
    private static Computer _pc;
    private static readonly object Lk = new object();
    private static readonly Dictionary<string, IControl> Taken = new Dictionary<string, IControl>();
    private static DateTime _lastCmd = DateTime.UtcNow;

    [DllImport("kernel32.dll")] private static extern bool SetConsoleCtrlHandler(CtrlHandler h, bool add);
    private delegate bool CtrlHandler(int sig);
    private static CtrlHandler _ctrl;

    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        int interval = 0;
        for (int i = 0; i < args.Length; i++)
            if (args[i] == "--loop") interval = i + 1 < args.Length && int.TryParse(args[i + 1], out var n) ? Math.Max(250, n) : 1000;

        _pc = new Computer
        {
            IsCpuEnabled = true, IsGpuEnabled = true, IsMemoryEnabled = true, IsMotherboardEnabled = true, IsStorageEnabled = true,
            IsControllerEnabled = interval > 0, IsNetworkEnabled = false, IsPsuEnabled = false, IsBatteryEnabled = false,
        };
        try { _pc.Open(); }
        catch (Exception e) { Console.WriteLine("{\"error\":" + Str(e.Message) + "}"); return 1; }

        if (interval == 0)
        {
            Update(); Thread.Sleep(600); Update();
            Console.WriteLine(Snapshot());
            _pc.Close();
            return 0;
        }

        // Pase lo que pase, al salir los ventiladores vuelven a automático.
        AppDomain.CurrentDomain.ProcessExit += (s, e) => ReleaseAll();
        AppDomain.CurrentDomain.UnhandledException += (s, e) => ReleaseAll();
        _ctrl = sig => { ReleaseAll(); return false; };
        SetConsoleCtrlHandler(_ctrl, true);

        var stop = new ManualResetEvent(false);
        new Thread(() =>
        {
            try
            {
                string line;
                while ((line = Console.In.ReadLine()) != null) { try { Command(line.Trim()); } catch { } }
            }
            catch { }
            ReleaseAll();
            stop.Set();
        }) { IsBackground = true }.Start();

        do
        {
            lock (Lk)
            {
                if (Taken.Count > 0 && (DateTime.UtcNow - _lastCmd).TotalSeconds > 8) ReleaseAllLocked();   // Dico no responde
                Update();
                try { Console.WriteLine(Snapshot()); Console.Out.Flush(); } catch { break; }
            }
        } while (!stop.WaitOne(interval));
        ReleaseAll();
        _pc.Close();
        return 0;
    }

    private static void Command(string line)
    {
        if (line.Length == 0) return;
        var p = line.Split(' ');
        lock (Lk)
        {
            _lastCmd = DateTime.UtcNow;
            if (p[0] == "ping") return;
            if (p[0] == "auto" && p.Length >= 2)
            {
                if (p[1] == "all") { ReleaseAllLocked(); return; }
                IControl c;
                if (Taken.TryGetValue(p[1], out c)) { try { c.SetDefault(); } catch { } Taken.Remove(p[1]); }
                return;
            }
            if (p[0] == "set" && p.Length >= 3)
            {
                float v;
                if (!float.TryParse(p[2], NumberStyles.Float, CultureInfo.InvariantCulture, out v)) return;
                var c = FindControl(p[1]);
                if (c == null) return;
                v = Math.Max(c.MinSoftwareValue, Math.Min(c.MaxSoftwareValue, v));
                c.SetSoftware(v);
                Taken[p[1]] = c;
            }
        }
    }

    private static IControl FindControl(string id)
    {
        foreach (var h in _pc.Hardware)
        {
            var c = FindIn(h, id); if (c != null) return c;
            foreach (var s in h.SubHardware) { c = FindIn(s, id); if (c != null) return c; }
        }
        return null;
    }
    private static IControl FindIn(IHardware h, string id)
    {
        foreach (var s in h.Sensors) if (s.Control != null && s.Identifier.ToString() == id) return s.Control;
        return null;
    }

    private static void ReleaseAll() { lock (Lk) ReleaseAllLocked(); }
    private static void ReleaseAllLocked()
    {
        foreach (var c in Taken.Values) { try { c.SetDefault(); } catch { } }
        Taken.Clear();
    }

    private static void Update()
    {
        foreach (var h in _pc.Hardware)
        {
            try { h.Update(); } catch { }
            foreach (var s in h.SubHardware) { try { s.Update(); } catch { } }
        }
    }

    // Velocidad real del procesador según Windows (frecuencia base × % de rendimiento). Funciona sin controlador.
    private static System.Management.ManagementObjectSearcher _freq;
    private static float? CpuMhz()
    {
        try
        {
            if (_freq == null) _freq = new System.Management.ManagementObjectSearcher(
                "SELECT ProcessorFrequency, PercentProcessorPerformance FROM Win32_PerfFormattedData_Counters_ProcessorInformation WHERE Name='_Total'");
            foreach (System.Management.ManagementObject o in _freq.Get())
            {
                double f = Convert.ToDouble(o["ProcessorFrequency"]), p = Convert.ToDouble(o["PercentProcessorPerformance"]);
                if (f > 0 && p > 0) return (float)(f * p / 100.0);
            }
        }
        catch { }
        return null;
    }

    private static bool PawnIoInstalled()
    {
        using (var k = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO"))
            return k != null;
    }

    private static string Snapshot()
    {
        var sb = new StringBuilder();
        sb.Append("{\"v\":2,\"pawnio\":").Append(PawnIoInstalled() ? "true" : "false")
          .Append(",\"cpuMhz\":").Append(Num(CpuMhz()))
          .Append(",\"hw\":[");
        bool first = true;
        foreach (var h in _pc.Hardware)
        {
            AppendHw(sb, h, null, ref first);
            foreach (var s in h.SubHardware) AppendHw(sb, s, h, ref first);
        }
        sb.Append("]}");
        return sb.ToString();
    }

    private static void AppendHw(StringBuilder sb, IHardware h, IHardware parent, ref bool first)
    {
        var sensors = new List<ISensor>();
        foreach (var s in h.Sensors) if ((s.Value.HasValue && !float.IsNaN(s.Value.Value)) || s.Control != null) sensors.Add(s);
        if (sensors.Count == 0) return;
        if (!first) sb.Append(',');
        first = false;
        sb.Append("{\"id\":").Append(Str(h.Identifier.ToString()))
          .Append(",\"name\":").Append(Str(h.Name))
          .Append(",\"type\":").Append(Str(h.HardwareType.ToString()))
          .Append(",\"parent\":").Append(parent == null ? "null" : Str(parent.Name))
          .Append(",\"sensors\":[");
        for (int i = 0; i < sensors.Count; i++)
        {
            var s = sensors[i];
            if (i > 0) sb.Append(',');
            sb.Append("{\"id\":").Append(Str(s.Identifier.ToString()))
              .Append(",\"name\":").Append(Str(s.Name))
              .Append(",\"type\":").Append(Str(s.SensorType.ToString()))
              .Append(",\"index\":").Append(s.Index)
              .Append(",\"value\":").Append(Num(s.Value))
              .Append(",\"min\":").Append(Num(s.Min))
              .Append(",\"max\":").Append(Num(s.Max));
            if (s.Control != null)
                sb.Append(",\"ctl\":{\"mode\":").Append(Str(s.Control.ControlMode.ToString()))
                  .Append(",\"lo\":").Append(Num(s.Control.MinSoftwareValue))
                  .Append(",\"hi\":").Append(Num(s.Control.MaxSoftwareValue))
                  .Append(",\"mine\":").Append(Taken.ContainsKey(s.Identifier.ToString()) ? "true" : "false").Append('}');
            sb.Append('}');
        }
        sb.Append("]}");
    }

    private static string Num(float? v) =>
        v.HasValue && !float.IsNaN(v.Value) && !float.IsInfinity(v.Value) ? Math.Round(v.Value, 2).ToString(CultureInfo.InvariantCulture) : "null";

    private static string Str(string s)
    {
        if (s == null) return "null";
        var sb = new StringBuilder("\"");
        foreach (var ch in s)
        {
            switch (ch)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (ch < 0x20) sb.Append("\\u").Append(((int)ch).ToString("x4"));
                    else sb.Append(ch);
                    break;
            }
        }
        return sb.Append('"').ToString();
    }
}
