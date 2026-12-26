#pragma once

// Minimal, exact ABI declarations for UE4SS v4.0.0 (Git SHA #30afe5ff, Game__Shipping__Win64 MSVC /MD)
// Verified directly against UE4SS.dll exports and CppUserModBase.hpp@30afe5ff.

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace RC
{
    using CharType = wchar_t;
    using StringType = std::wstring;
    using StringViewType = std::wstring_view;

    struct CStringView
    {
        const CharType* data{};
        size_t size{};
    };

    namespace GUI
    {
        class GUITab;
    }

    namespace LuaMadeSimple
    {
        class Lua;
    }

    class CppUserModBase;

    using ModEvent_OnUE4SSUpdate = void (*)(CppUserModBase*);
    using ModEvent_OnUnrealInit = void (*)(CppUserModBase*);
    using ModEvent_OnUIInit = void (*)(CppUserModBase*);
    using ModEvent_OnProgramStart = void (*)(CppUserModBase*);
    using ModEvent_OnDllLoad = void (*)(CppUserModBase*, CStringView);

    class CppUserModBase
    {
      protected:
        std::vector<std::shared_ptr<GUI::GUITab>> GUITabs{};

      public:
        StringType ModName{};
        StringType ModVersion{};
        StringType ModDescription{};
        StringType ModAuthors{};
        StringType ModIntendedSDKVersion{};

      public:
        __declspec(dllimport) CppUserModBase();
        __declspec(dllimport) virtual ~CppUserModBase();

      public:
        __declspec(dllimport) virtual auto on_update() -> void;
        __declspec(dllimport) virtual auto on_unreal_init() -> void;
        __declspec(dllimport) virtual auto on_ui_init() -> void;
        __declspec(dllimport) virtual auto on_program_start() -> void;
        __declspec(dllimport) virtual auto on_lua_start(StringViewType, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, std::vector<LuaMadeSimple::Lua*>&) -> void;
        __declspec(dllimport) virtual auto on_lua_start(LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, std::vector<LuaMadeSimple::Lua*>&) -> void;
        __declspec(dllimport) virtual auto on_lua_stop(StringViewType, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, std::vector<LuaMadeSimple::Lua*>&) -> void;
        __declspec(dllimport) virtual auto on_lua_stop(LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, std::vector<LuaMadeSimple::Lua*>&) -> void;
        __declspec(dllimport) virtual auto on_dll_load(StringViewType) -> void;
        __declspec(dllimport) virtual auto render_tab() -> void;
        __declspec(dllimport) virtual auto on_lua_start(StringViewType, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua*) -> void;
        __declspec(dllimport) virtual auto on_lua_start(LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua*) -> void;
        __declspec(dllimport) virtual auto on_lua_stop(StringViewType, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua*) -> void;
        __declspec(dllimport) virtual auto on_lua_stop(LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua&, LuaMadeSimple::Lua*) -> void;
        __declspec(dllimport) virtual auto on_cpp_mods_loaded() -> void;

      protected:
        __declspec(dllimport) auto register_on_ue4ss_update(ModEvent_OnUE4SSUpdate) -> void;
        __declspec(dllimport) auto register_on_unreal_init(ModEvent_OnUnrealInit) -> void;
        __declspec(dllimport) auto register_on_program_start(ModEvent_OnProgramStart) -> void;
    };

    namespace Output
    {
        __declspec(dllimport) auto send(std::wstring_view content) -> void;
    }

    namespace Unreal
    {
        template <typename T>
        class TObjectPtr
        {
          public:
            T* ObjectPtr;
        };

        class FName
        {
          public:
            uint64_t Raw{};
            __declspec(dllimport) auto ToString() -> std::wstring;
            __declspec(dllimport) auto ToString() const -> const std::wstring;
        };

        class FFieldClass
        {
          public:
            __declspec(dllimport) auto GetName() const -> std::wstring;
        };

        class FField
        {
          private:
            __declspec(dllimport) auto GetNext() -> FField*&;
            __declspec(dllimport) auto GetClassPrivate() -> FFieldClass*&;

          public:
            __declspec(dllimport) auto GetName() -> std::wstring;
            __declspec(dllimport) auto GetName() const -> std::wstring;
            __declspec(dllimport) auto GetFullName() -> std::wstring;
            inline FField* Next() { return GetNext(); }
            inline FFieldClass* ClassPrivate() { return GetClassPrivate(); }
        };

        class FProperty : public FField
        {
          public:
            __declspec(dllimport) auto GetOffset_Internal() -> int32_t&;
            __declspec(dllimport) auto GetOffset_Internal() const -> const int32_t&;
            __declspec(dllimport) auto GetElementSize() -> int32_t&;
            __declspec(dllimport) auto GetElementSize() const -> const int32_t&;
            __declspec(dllimport) auto InitializeValue_InContainer(void* Container) const -> void;
            __declspec(dllimport) auto DestroyValue_InContainer(void* Container) -> void;
        };

        class FBoolProperty : public FProperty
        {
          public:
            __declspec(dllimport) auto SetPropertyValue(void* Addr, bool Value) -> void;
            __declspec(dllimport) auto GetByteOffset() const -> const uint8_t&;
            __declspec(dllimport) auto GetByteMask() const -> const uint8_t&;
            __declspec(dllimport) auto GetFieldMask() const -> const uint8_t&;
        };

        class UField;
        class UEnum;
        class UStruct;
        class UScriptStruct;
        class UClass;
        class UFunction;
        class UWorld;
        class UEngine;

        class FByteProperty : public FProperty
        {
          public:
            __declspec(dllimport) auto GetEnum() -> TObjectPtr<UEnum>&;
        };

        class FEnumProperty : public FProperty
        {
          public:
            __declspec(dllimport) auto GetEnum() -> TObjectPtr<UEnum>&;
        };

        class FStructProperty : public FProperty
        {
          public:
            __declspec(dllimport) auto GetStruct() -> TObjectPtr<UScriptStruct>&;
        };

        class FArrayProperty : public FProperty
        {
          public:
            __declspec(dllimport) auto GetInner() -> FProperty*&;
        };

        struct FScriptSparseArrayLayout
        {
            // ElementOffset is always 0 in UE5
            int32_t Alignment;
            int32_t Size;
        };

        struct FScriptSetLayout
        {
            // ElementOffset is always 0 in UE5
            int32_t HashNextIdOffset;
            int32_t HashIndexOffset;
            int32_t Size;
            FScriptSparseArrayLayout SparseArrayLayout;
        };

        struct FScriptMapLayout
        {
            // KeyOffset is always 0 from TPair in UE5 (not stored here)
            int32_t ValueOffset;
            FScriptSetLayout SetLayout;
        };

        class FMapProperty : public FProperty
        {
          public:
            __declspec(dllimport) auto GetKeyProp() -> FProperty*&;
            __declspec(dllimport) auto GetValueProp() -> FProperty*&;
            __declspec(dllimport) auto GetMapLayout() -> FScriptMapLayout&;
        };

        class UObjectBase
        {
          public:
            __declspec(dllimport) auto GetClassPrivate() -> UClass*&;
            __declspec(dllimport) auto GetOuterPrivate() -> class UObject*&;
            __declspec(dllimport) auto GetNamePrivate() -> FName&;
        };

        class UObject : public UObjectBase
        {
          public:
            __declspec(dllimport) auto IsUnreachable() -> bool;
            __declspec(dllimport) auto GetName() const -> std::wstring;
            __declspec(dllimport) auto GetFullName(UObject* StopOuter = nullptr) const -> std::wstring;
            __declspec(dllimport) auto GetFunctionByNameInChain(const wchar_t* FunctionName) -> UFunction*;
            __declspec(dllimport) auto GetPropertyByNameInChain(const wchar_t* PropertyName) -> FProperty*;
            __declspec(dllimport) auto GetValuePtrByPropertyNameInChain(const wchar_t* PropertyName) -> void*;
            __declspec(dllimport) auto ProcessEvent(UFunction* Function, void* Parms) -> void;
            __declspec(dllimport) auto GetWorld() const -> UWorld*;
        };

        class UField : public UObject
        {
          public:
            __declspec(dllimport) auto GetNext() -> TObjectPtr<UField>&;
        };

        class UEnum : public UField
        {
        };

        class UStruct : public UField
        {
          public:
            __declspec(dllimport) auto GetChildren() -> TObjectPtr<UField>&;
            __declspec(dllimport) auto GetChildProperties() -> FField*&;
            __declspec(dllimport) auto GetSuperStruct() -> UStruct*&;
            __declspec(dllimport) auto GetPropertiesSize() -> int32_t&;
        };

        class UScriptStruct : public UStruct
        {
        };

        class UClass : public UStruct
        {
        };

        class UFunction : public UStruct
        {
          public:
            __declspec(dllimport) auto GetParmsSize() -> uint16_t&;
            __declspec(dllimport) auto GetParmsSize() const -> const uint16_t&;
        };

        namespace UObjectGlobals
        {
            __declspec(dllimport) auto FindFirstOf(const wchar_t* ClassName) -> UObject*;
            __declspec(dllimport) auto FindAllOf(const wchar_t* ClassName, std::vector<UObject*>& Out) -> void;
        }

        class FUObjectHashTables
        {
          public:
            __declspec(dllimport) static auto StaticFindObjectByPath(UClass* Class, const wchar_t* ObjectPath, bool ExactClass = false, bool AnyPackage = false) -> UObject*;
        };

        __declspec(dllimport) auto IsInGameThread() -> bool;

        namespace Hook
        {
            using ProcessEventCallback = std::function<void(UObject*, UFunction*, void*)>;
            using EngineTickCallback = std::function<void(UEngine*, float)>;
            __declspec(dllimport) auto RegisterProcessEventPreCallback(ProcessEventCallback Callback) -> void;
            __declspec(dllimport) auto RegisterEngineTickPostCallback(EngineTickCallback Callback) -> void;
        }
    } // namespace Unreal
} // namespace RC
