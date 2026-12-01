# btop with a "copy command/PID" keybind
{ pkgs, lib, ... }:

pkgs.btop.overrideAttrs (old: {
  patches = (old.patches or [ ]) ++ [
    (pkgs.writeText "btop-copy-command.patch" ''
--- a/src/btop_draw.cpp
+++ b/src/btop_draw.cpp
@@ -1609,7 +1609,7 @@
 	bool is_last_process_in_list = false;
 	int selected_pid = 0, selected_depth = 0;
 	int scroll_pos;
-	string selected_name;
+	string selected_name, selected_cmd;
 	std::unordered_map<size_t, Draw::Graph> p_graphs;
 	std::unordered_map<size_t, bool> p_wide_cmd;
 	std::unordered_map<size_t, int> p_counters;
@@ -1866,6 +1866,14 @@
 				    	hi_color, 'F', t_color, "ollow",
 				    	Fx::ub, title_right);
 				    if (selected == 0) Input::mouse_mappings["F"] = {d_y, mouse_x, 1, 6};
+				    mouse_x += 8;
+				}
+				if (width > 94) {
+					out += title_left + t_color + "copy " + hi_color + Fx::b + 'Y' + Fx::ub + t_color + ":cmd " + hi_color + Fx::b + 'I' + Fx::ub + t_color + ":pid" + title_right;
+					if (alive and selected == 0) {
+						Input::mouse_mappings["Y"] = {d_y, mouse_x + 5, 1, 5};
+						Input::mouse_mappings["I"] = {d_y, mouse_x + 11, 1, 5};
+					}
 				}
 
 				//? Labels
@@ -1977,6 +1985,14 @@
 			    	hi_color, 'F', t_color, "ollow",
 			    	Fx::ub, title_right_down);
 			    if (selected > 0) Input::mouse_mappings["F"] = {y + height - 1, mouse_x, 1, 6};
+			    mouse_x += 8;
+			}
+			if (width > 94) {
+				out += title_left_down + t_color + "copy " + hi_color + Fx::b + 'Y' + Fx::ub + t_color + ":cmd " + hi_color + Fx::b + 'I' + Fx::ub + t_color + ":pid" + title_right_down;
+				if (selected > 0) {
+					Input::mouse_mappings["Y"] = {y + height - 1, mouse_x + 5, 1, 5};
+					Input::mouse_mappings["I"] = {y + height - 1, mouse_x + 11, 1, 5};
+				}
 			}
 
 			//? Labels for fields in list
@@ -2052,6 +2068,7 @@
 			if (is_selected) {
 				selected_pid = (int)p.pid;
 				selected_name = p.name;
+				selected_cmd = p.cmd;
 				selected_depth = p.depth;
 			}
 
@@ -2237,6 +2254,7 @@
 		if (selected == 0 and selected_pid != 0) {
 			selected_pid = 0;
 			selected_name.clear();
+			selected_cmd.clear();
 		}
 		redraw = false;
 		return out + Fx::reset;
--- a/src/btop_input.cpp
+++ b/src/btop_input.cpp
@@ -16,6 +16,7 @@
 tab-size = 4
 */
 
+#include <cstdio>
 #include <limits>
 #include <ranges>
 #include <vector>
@@ -211,6 +212,16 @@
 		// do not need it, actually
 	}
 
+	//* Pipe text to the first available clipboard tool: wl-copy (Wayland), xclip (X11) or pbcopy (macOS)
+	static void copy_to_clipboard(const string& text) {
+		auto old_handler = signal(SIGPIPE, SIG_IGN); //? a tool exiting early must not kill btop
+		if (FILE* p = popen("(wl-copy || xclip -selection clipboard || pbcopy) >/dev/null 2>&1", "w")) {
+			fwrite(text.data(), 1, text.size(), p);
+			pclose(p);
+		}
+		signal(SIGPIPE, old_handler);
+	}
+
 	void process(const std::string_view key) {
 		if (key.empty()) return;
 		try {
@@ -513,6 +524,13 @@
 					Menu::show(Menu::Menus::SignalChoose);
 					return;
 				}
+				else if (is_in(key, "Y", "I") and (Config::getB("show_detailed") or Config::getI("selected_pid") > 0)) {
+					atomic_wait(Runner::active);
+					const bool sel = Config::getI("proc_selected") > 0;
+					copy_to_clipboard(key == "I" ? to_string(Config::getI(sel ? "selected_pid" : "detailed_pid"))
+												: (sel ? Proc::selected_cmd : Proc::detailed.entry.cmd));
+					return;
+				}
 				else if (key == "N" and (Config::getB("show_detailed") or Config::getI("selected_pid") > 0)) {
 					atomic_wait(Runner::active);
 				    if (Config::getB("show_detailed") and Config::getI("proc_selected") == 0 and Proc::detailed.status == "Dead") return;
--- a/src/btop_menu.cpp
+++ b/src/btop_menu.cpp
@@ -215,6 +215,8 @@
 		{"Selected k", "Kill selected process with SIGKILL - 9."},
 		{"Selected s", "Select or enter signal to send to process."},
 		{"Selected N", "Select new nice value for selected process."},
+		{"Selected Y", "Copy the full command line of the selected process."},
+		{"Selected I", "Copy the PID of the selected process."},
 		{"", " "},
 		{"", "For bug reporting and project updates, visit:"},
 		{"", "https://github.com/aristocratos/btop"},
--- a/src/btop_shared.hpp
+++ b/src/btop_shared.hpp
@@ -372,7 +372,7 @@
 	extern atomic<int> detailed_pid;
 	extern int selected_pid, start, selected, collapse, expand, filter_found, selected_depth, toggle_children, collapse_all;
 	extern int scroll_pos;
-	extern string selected_name;
+	extern string selected_name, selected_cmd;
 	extern atomic<bool> resized;
 
 	//? Contains the valid sorting options for processes
'')
  ];

  nativeBuildInputs = (old.nativeBuildInputs or [ ]) ++ [ pkgs.makeWrapper ];
  postInstall = (old.postInstall or "") + ''
    wrapProgram $out/bin/btop \
      --suffix PATH : ${lib.makeBinPath [ pkgs.wl-clipboard pkgs.xclip ]}
  '';
})
