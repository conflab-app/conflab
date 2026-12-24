// Makes hold.exe on Windows: it runs the command line in HOLD_LINE in a job that ends all that is in it when
// hold.exe ends, however that is. As the program that Codex's own Windows sandbox (mxc) puts around a command.
import path from 'node:path';
import { compile } from '../../src/windows-tries.mjs';

const SOURCE = `using System; using System.Runtime.InteropServices;
class P {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public long a, b; public uint flags; public UIntPtr c, d; public uint e; public UIntPtr f; public uint g, h; }
  [StructLayout(LayoutKind.Sequential)] struct Limits { public Basic basic; public ulong a, b, c, d, e, f; public UIntPtr g, h, i, j; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Start {
    public int size; public string a, b, c; public int d, e, f, g, h, i, j, flags; public short k, l; public IntPtr m, input, output, error; }
  [StructLayout(LayoutKind.Sequential)] struct Started { public IntPtr process, thread; public int a, b; }
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr a, IntPtr b);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool CreateProcessW(string file, System.Text.StringBuilder line, IntPtr a, IntPtr b, bool inherit, uint flags, IntPtr env, string cwd, ref Start start, out Started started);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr process, uint ms);
  static int Main() {
    var limits = new Limits(); limits.basic.flags = 0x2000;   // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    IntPtr job = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
    if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)) || !AssignProcessToJobObject(job, GetCurrentProcess())) { Console.WriteLine("no job"); return 1; }
    var start = new Start(); start.size = Marshal.SizeOf(start); start.flags = 0x100;   // STARTF_USESTDHANDLES
    start.input = GetStdHandle(-10); start.output = GetStdHandle(-11); start.error = GetStdHandle(-12);
    Started started;
    if (!CreateProcessW(null, new System.Text.StringBuilder(Environment.GetEnvironmentVariable("HOLD_LINE")), IntPtr.Zero, IntPtr.Zero, true, 0x08000000, IntPtr.Zero, null, ref start, out started)) { Console.WriteLine("not started"); return 1; }
    WaitForSingleObject(started.process, 0xffffffff);
    return 0;
  }
}`;
export async function makeHold(dir) {
  const file = path.join(dir, 'hold.exe');
  await compile(process.env, file, SOURCE);
  return file;
}
