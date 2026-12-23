// Ximi — Ghidra headless exporter.
// Runs as a postScript from analyzeHeadless: -postScript ExportXimi.java <out.json>
// @category Ximi
import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Data;
import ghidra.program.model.listing.DataIterator;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.FunctionIterator;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;
import ghidra.program.model.listing.Program;
import ghidra.program.model.mem.MemoryBlock;
import ghidra.program.model.symbol.ExternalLocation;
import ghidra.program.model.symbol.Symbol;
import ghidra.program.model.symbol.SymbolIterator;
import ghidra.program.model.symbol.SymbolTable;

import java.io.FileWriter;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

public class ExportXimi extends GhidraScript {

    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        if (args.length < 1) {
            printerr("Usage: ExportXimi.java <out.json>");
            return;
        }
        Program program = currentProgram;
        Gson gson = new GsonBuilder().setPrettyPrinting().disableHtmlEscaping().create();

        JsonObject root = new JsonObject();

        JsonObject target = new JsonObject();
        target.addProperty("name", program.getName());
        target.addProperty("executablePath", program.getExecutablePath());
        target.addProperty("format", program.getExecutableFormat());
        target.addProperty("language", program.getLanguageID().toString());
        target.addProperty("processor", program.getLanguage().getProcessor().toString());
        target.addProperty("compiler", program.getCompilerSpec().getCompilerSpecID().toString());
        target.addProperty("imageBase", "0x" + program.getImageBase().toString());
        target.addProperty("md5", program.getExecutableMD5());
        target.addProperty("sha256", program.getExecutableSHA256());
        root.add("target", target);

        // Decompiler
        DecompInterface decomp = new DecompInterface();
        decomp.openProgram(program);

        // Functions
        JsonArray functions = new JsonArray();
        FunctionIterator fnIter = program.getFunctionManager().getFunctions(true);
        Set<String> fnAddresses = new HashSet<>();
        while (fnIter.hasNext() && !monitor.isCancelled()) {
            Function fn = fnIter.next();
            fnAddresses.add(fn.getEntryPoint().toString());
            JsonObject o = new JsonObject();
            o.addProperty("address", fn.getEntryPoint().toString());
            o.addProperty("name", fn.getName());
            o.addProperty("signature", fn.getPrototypeString(false, false));
            o.addProperty("size", fn.getBody().getNumAddresses());
            o.addProperty("external", fn.isExternal());
            o.addProperty("thunk", fn.isThunk());

            // Decompile up to 40 non-thunk functions
            if (!fn.isThunk() && !fn.isExternal() && functions.size() < 40) {
                DecompileResults res = decomp.decompileFunction(fn, 30, monitor);
                if (res != null && res.decompileCompleted()) {
                    o.addProperty("decompiled", res.getDecompiledFunction().getC());
                }
            }

            // Disassembly
            JsonArray disasm = new JsonArray();
            InstructionIterator insIter = program.getListing().getInstructions(fn.getBody(), true);
            int n = 0;
            while (insIter.hasNext() && n < 400 && !monitor.isCancelled()) {
                Instruction ins = insIter.next();
                JsonObject line = new JsonObject();
                line.addProperty("address", ins.getAddress().toString());
                line.addProperty("bytes", bytesToHex(ins.getBytes()));
                line.addProperty("instruction", ins.toString());
                disasm.add(line);
                n++;
            }
            if (disasm.size() > 0) o.add("disassembly", disasm);

            // Callees
            JsonArray callees = new JsonArray();
            Set<Function> called = fn.getCalledFunctions(monitor);
            int c = 0;
            for (Function callee : called) {
                if (c++ >= 60) break;
                JsonObject ce = new JsonObject();
                ce.addProperty("name", callee.getName());
                ce.addProperty("address", callee.getEntryPoint().toString());
                ce.addProperty("external", callee.isExternal());
                callees.add(ce);
            }
            o.add("callees", callees);
            functions.add(o);
        }
        root.add("functions", functions);

        // Imports (external symbols)
        JsonArray imports = new JsonArray();
        SymbolTable st = program.getSymbolTable();
        SymbolIterator symIter = st.getExternalSymbols();
        while (symIter.hasNext() && !monitor.isCancelled()) {
            Symbol sym = symIter.next();
            JsonObject o = new JsonObject();
            o.addProperty("name", sym.getName());
            if (sym.getParentNamespace() != null) {
                o.addProperty("namespace", sym.getParentNamespace().getName(true));
            }
            imports.add(o);
        }
        root.add("imports", imports);

        // Exports / entry points
        JsonArray exports = new JsonArray();
        var epIter = st.getExternalEntryPointIterator();
        while (epIter.hasNext() && !monitor.isCancelled()) {
            Address addr = epIter.next();
            Symbol s = st.getPrimarySymbol(addr);
            JsonObject o = new JsonObject();
            o.addProperty("address", addr.toString());
            o.addProperty("name", s != null ? s.getName() : "");
            exports.add(o);
        }
        root.add("exports", exports);

        // Meaningful strings (defined string data, skip empty)
        JsonArray strings = new JsonArray();
        DataIterator dataIter = program.getListing().getDefinedData(true);
        int sc = 0;
        while (dataIter.hasNext() && sc < 500 && !monitor.isCancelled()) {
            Data d = dataIter.next();
            Object v = d.getValue();
            if (v instanceof String) {
                String s = (String) v;
                if (!s.isEmpty()) {
                    JsonObject o = new JsonObject();
                    o.addProperty("address", d.getAddress().toString());
                    o.addProperty("value", s);
                    strings.add(o);
                    sc++;
                }
            }
        }
        root.add("strings", strings);

        // Segments
        JsonArray segments = new JsonArray();
        for (MemoryBlock block : program.getMemory().getBlocks()) {
            JsonObject o = new JsonObject();
            o.addProperty("name", block.getName());
            o.addProperty("start", block.getStart().toString());
            o.addProperty("end", block.getEnd().toString());
            o.addProperty("size", block.getSize());
            o.addProperty("permissions", (block.isRead() ? "r" : "-") + (block.isWrite() ? "w" : "-") + (block.isExecute() ? "x" : "-"));
            segments.add(o);
        }
        root.add("segments", segments);

        try (FileWriter writer = new FileWriter(args[0])) {
            gson.toJson(root, writer);
        }
        println("[ximi] Exported " + functions.size() + " functions to " + args[0]);
    }

    private String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder();
        for (byte b : bytes) sb.append(String.format("%02x", b));
        return sb.toString();
    }
}
